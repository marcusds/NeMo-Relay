// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'node:crypto';

import {
  GatewayClient,
  faultBlockReason,
  hookForwardTransport,
  httpTransport,
  type HookTransport,
} from './src/gateway-client.ts';
import { decideRedirect } from './src/model-redirect.ts';
import type {
  ModelRequestEvent,
  OpenCodeEvent,
  Plugin,
  PluginContext,
  Registration,
  ToolAfterEvent,
  ToolBeforeEvent,
} from './src/opencode-types.ts';
import { SessionTree, type SessionOwner } from './src/session-tree.ts';

export type RelayPluginOptions = {
  /** Gateway root URL, such as `http://127.0.0.1:4040`. */
  gatewayUrl: string;
  /**
   * The `nemo-relay run` invocation's transparent-proxy credential. When set, hooks are posted
   * over HTTP and unmatched providers are redirected by naming their endpoint.
   */
  proxyToken?: string;
  /** Force a transport. Defaults to `http` with a proxy token and `hook-forward` without. */
  transport?: 'http' | 'hook-forward';
  /** Relay executable for the `hook-forward` transport. */
  relayCommand?: string;
  timeoutMs?: number;
  /** What a gated tool call does when the gateway cannot decide. Defaults to `open`. */
  onFault?: 'open' | 'closed';
  /** Whether to point model traffic at the gateway. Defaults to `auto`. */
  redirect?: 'auto' | 'off';
  /** Provider base URLs the gateway is configured to forward to, for runs without a proxy token. */
  upstreams?: readonly string[];
};

export const PLUGIN_ID = 'nemo-relay.opencode';
const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 2_147_483_647;
const SESSION_HEADER = 'x-nemo-relay-session-id';
const SUBAGENT_HEADER = 'x-nemo-relay-subagent-id';
const MAX_RESULT_TEXT = 64 * 1024;

export function createRelayPlugin(options: RelayPluginOptions): Plugin {
  return { id: PLUGIN_ID, setup: (context) => setup(context, options) };
}

async function setup(context: PluginContext, options: RelayPluginOptions) {
  const gatewayUrl = options.gatewayUrl.replace(/\/+$/, '');
  const timeoutMs = Math.min(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
  const client = new GatewayClient(transportFor(options, gatewayUrl, timeoutMs), timeoutMs);
  const tree = new SessionTree((sessionID) => context.session.get({ sessionID }));
  const startedRoots = new Set<string>();
  const reportedRedirects = new Set<string>();
  const abort = new AbortController();

  const ensureRoot = (root: string) => {
    if (startedRoots.has(root)) return;
    startedRoots.add(root);
    client.send({ session_id: root, hook_event_name: 'session_start' });
  };
  const endRoot = (root: string, reason: string) => {
    if (!startedRoots.delete(root)) return;
    client.send({ session_id: root, hook_event_name: 'session_end', reason });
  };
  const ownerOf = async (sessionID: string) => {
    const owner = await tree.resolve(sessionID);
    ensureRoot(owner.root);
    return owner;
  };

  const registrations: Registration[] = [
    await context.session.hook('model.request', async (event) => {
      const owner = await ownerOf(event.sessionID);
      redirectModelRequest(event, owner);
    }),
    await context.tool.hook('execute.before', async (event) => {
      await gateToolCall(event, await ownerOf(event.sessionID));
    }),
    await context.tool.hook('execute.after', async (event) => {
      client.send({ ...base(await ownerOf(event.sessionID), 'tool_execute_after'), ...toolEnd(event) });
    }),
  ];
  void consumeEvents(context.event.subscribe({ signal: abort.signal }));

  function redirectModelRequest(event: ModelRequestEvent, owner: SessionOwner): void {
    const decision = decideRedirect(
      {
        gatewayUrl,
        mode: options.redirect ?? 'auto',
        upstreams: options.upstreams ?? [],
        ...(options.proxyToken ? { proxyToken: options.proxyToken } : {}),
      },
      event.model.providerID,
      event.baseURL,
    );
    if (decision.kind === 'redirect') {
      event.baseURL = decision.baseURL;
      Object.assign(event.headers, decision.headers);
      event.headers[SESSION_HEADER] = owner.root;
      if (owner.subagent) event.headers[SUBAGENT_HEADER] = owner.subagent;
    }
    const key = `${owner.root}\u0000${event.model.providerID}\u0000${event.kind}`;
    if (reportedRedirects.has(key)) return;
    reportedRedirects.add(key);
    client.send({
      ...base(owner, 'model_redirect'),
      provider: event.model.providerID,
      model: event.model.id,
      request_kind: event.kind,
      redirected: decision.kind === 'redirect',
      ...(decision.kind === 'redirect' ? { upstream: decision.upstream } : { code: decision.code, reason: decision.reason }),
    });
  }

  async function gateToolCall(event: ToolBeforeEvent, owner: SessionOwner): Promise<void> {
    const outcome = await client.post({
      ...base(owner, 'tool_execute_before'),
      tool_call_id: event.id,
      tool_name: event.tool,
      agent_type: event.agent,
      message_id: event.messageID,
      ...(event.codemode === undefined ? {} : { codemode: event.codemode }),
      input: event.input,
    });
    if (outcome.kind === 'block') throw new Error(outcome.reason);
    if (outcome.kind === 'fault') {
      if (options.onFault === 'closed') throw new Error(faultBlockReason(event.tool, outcome));
      return;
    }
    const rewrite = outcome.body?.tool_call;
    if (rewrite && rewrite.tool_call_id === event.id && 'input' in rewrite) event.input = rewrite.input;
  }

  async function consumeEvents(stream: AsyncIterable<OpenCodeEvent>): Promise<void> {
    try {
      for await (const event of stream) await handleEvent(event);
    } catch {
      // Ends with the abort at teardown; any other failure costs only observability.
    }
  }

  async function handleEvent(event: OpenCodeEvent): Promise<void> {
    const data = event.data ?? {};
    const sessionID = typeof data.sessionID === 'string' ? data.sessionID : undefined;
    if (!sessionID) return;
    switch (event.type) {
      case 'session.created': {
        tree.prime(sessionID, typeof data.parentID === 'string' ? data.parentID : undefined);
        await ownerOf(sessionID);
        return;
      }
      case 'session.deleted': {
        const owner = await tree.resolve(sessionID);
        tree.forget(sessionID);
        if (!owner.subagent) endRoot(owner.root, 'deleted');
        return;
      }
      case 'session.execution.started': {
        const owner = await ownerOf(sessionID);
        client.send(owner.subagent ? base(owner, 'subagent_start') : base(owner, 'execution_started'));
        return;
      }
      case 'session.execution.succeeded':
      case 'session.execution.failed':
      case 'session.execution.interrupted': {
        const owner = await ownerOf(sessionID);
        client.send({
          ...base(owner, owner.subagent ? 'subagent_end' : 'execution_ended'),
          status: event.type.slice('session.execution.'.length),
          ...(typeof data.reason === 'string' ? { reason: data.reason } : {}),
          ...errorField(data.error),
        });
        return;
      }
      case 'session.compaction.started':
      case 'session.compaction.ended':
      case 'session.compaction.failed': {
        const owner = await ownerOf(sessionID);
        client.send({
          ...base(owner, `compaction_${event.type.slice('session.compaction.'.length)}`),
          ...(typeof data.reason === 'string' ? { reason: data.reason } : {}),
          ...errorField(data.error),
        });
        return;
      }
      default:
        return;
    }
  }

  return async () => {
    abort.abort();
    await Promise.all(registrations.map((registration) => registration.dispose()));
    for (const root of [...startedRoots]) endRoot(root, 'plugin_shutdown');
    await client.flush();
    client.close();
  };
}

function transportFor(options: RelayPluginOptions, gatewayUrl: string, timeoutMs: number): HookTransport {
  const transport = options.transport ?? (options.proxyToken ? 'http' : 'hook-forward');
  if (transport === 'http') {
    if (!options.proxyToken) throw new Error('the http transport requires a proxy token');
    return httpTransport(gatewayUrl, options.proxyToken, timeoutMs);
  }
  return hookForwardTransport({
    command: options.relayCommand ?? 'nemo-relay',
    gatewayUrl,
    clientId: randomUUID(),
    timeoutMs,
    transparentRun: options.proxyToken !== undefined,
  });
}

function base(owner: SessionOwner, hookEventName: string): Record<string, unknown> {
  return {
    session_id: owner.root,
    ...(owner.subagent ? { subagent_id: owner.subagent } : {}),
    hook_event_name: hookEventName,
  };
}

function toolEnd(event: ToolAfterEvent): Record<string, unknown> {
  const common = { tool_call_id: event.id, tool_name: event.tool, agent_type: event.agent, input: event.input };
  if (event.status === 'error') {
    return { ...common, status: 'error', result: { error: event.error.message ?? 'tool failed' } };
  }
  const text = (event.result.content ?? [])
    .flatMap((part) => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : []))
    .join('\n')
    .slice(0, MAX_RESULT_TEXT);
  return {
    ...common,
    status: 'success',
    result: { ...(event.result.output === undefined ? {} : { output: event.result.output }), text },
  };
}

function errorField(error: unknown): Record<string, unknown> {
  if (!error || typeof error !== 'object') return {};
  const { type, message } = error as { type?: unknown; message?: unknown };
  return { error: { ...(typeof type === 'string' ? { type } : {}), ...(typeof message === 'string' ? { message } : {}) } };
}

/** Options for an OpenCode that loads this module by path, read from its environment. */
export function optionsFromEnv(env: Record<string, string | undefined> = process.env): RelayPluginOptions {
  const timeout = Number(env.NEMO_RELAY_OPENCODE_TIMEOUT_MS);
  const upstreams = env.NEMO_RELAY_OPENCODE_UPSTREAMS?.split(',').map((value) => value.trim()).filter(Boolean);
  return {
    gatewayUrl: env.NEMO_RELAY_OPENCODE_GATEWAY_URL ?? 'http://127.0.0.1:4040',
    ...(env.NEMO_RELAY_PROXY_CREDENTIAL ? { proxyToken: env.NEMO_RELAY_PROXY_CREDENTIAL } : {}),
    ...(env.NEMO_RELAY_OPENCODE_COMMAND ? { relayCommand: env.NEMO_RELAY_OPENCODE_COMMAND } : {}),
    ...(Number.isFinite(timeout) && timeout > 0 ? { timeoutMs: timeout } : {}),
    onFault: env.NEMO_RELAY_OPENCODE_FAIL === 'closed' ? 'closed' : 'open',
    redirect: env.NEMO_RELAY_OPENCODE_REDIRECT === 'off' ? 'off' : 'auto',
    ...(upstreams?.length ? { upstreams } : {}),
  };
}

const plugin: Plugin = {
  id: PLUGIN_ID,
  setup: (context) => setup(context, optionsFromEnv()),
};

export default plugin;
