// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

/**
 * Delivers hooks to the gateway's `/hooks/opencode` endpoint.
 *
 * Same wire contract as the pi extension: 2xx allows (the body may carry
 * `{"tool_call": {"tool_call_id", "input"}}` rewritten arguments), 403 with
 * `error.type = "nemo_relay_guardrail_rejected"` blocks with `error.reason`, and anything else
 * is a fault resolved by the configured policy.
 *
 * Two transports:
 *
 * - `http` posts directly with `fetch`, authenticated by the transparent-proxy credential of
 *   the `nemo-relay run` invocation that started the gateway. No process is spawned, which is
 *   what makes per-hook delivery cheap under Bun.
 * - `hook-forward` keeps one `nemo-relay hook-forward opencode --pi-extension-stream` child per
 *   plugin instance. That child performs the bootstrap challenge a persistent or daemon gateway
 *   requires, which a plain HTTP client cannot.
 *
 * Every post is serialized, so the gateway sees `session_start` before the first tool and a
 * tool start before its end.
 */

export type HookOutcome =
  | { kind: 'allow'; body?: { tool_call?: { tool_call_id?: unknown; input?: unknown } } }
  | { kind: 'block'; reason: string }
  | { kind: 'fault'; origin: 'transport' | 'timeout' | 'response'; detail: string };

export type HookResponse = { status: number; body: string };

export type HookTransport = {
  send(body: string): Promise<HookResponse>;
  close(): void;
};

export const HOOK_PATH = '/hooks/opencode';
export const PROXY_TOKEN_HEADER = 'x-nemo-relay-proxy-token';
const GUARDRAIL_REJECTION_TYPE = 'nemo_relay_guardrail_rejected';
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

class TimeoutError extends Error {}

export function httpTransport(gatewayUrl: string, proxyToken: string, timeoutMs: number): HookTransport {
  return {
    async send(body) {
      let response: Response;
      try {
        response = await fetch(`${gatewayUrl}${HOOK_PATH}`, {
          method: 'POST',
          redirect: 'error',
          headers: { 'content-type': 'application/json', [PROXY_TOKEN_HEADER]: proxyToken },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        if (error instanceof Error && error.name === 'TimeoutError') throw new TimeoutError(error.message);
        throw error;
      }
      return { status: response.status, body: await response.text() };
    },
    close() {},
  };
}

export function hookForwardTransport(options: {
  command: string;
  gatewayUrl: string;
  clientId: string;
  timeoutMs: number;
  transparentRun: boolean;
}): HookTransport {
  const args = [
    'hook-forward', 'opencode',
    '--gateway-url', options.gatewayUrl,
    '--pi-extension-client', options.clientId,
    '--pi-extension-stream',
    '--fail-closed',
  ];
  if (options.transparentRun) args.push('--transparent-run');
  let stream: ForwardStream | undefined;
  return {
    send(body) {
      if (!stream || stream.closed) stream = new ForwardStream(options.command, args);
      return stream.send(body, options.timeoutMs);
    },
    close() {
      stream?.close();
    },
  };
}

class ForwardStream {
  closed = false;
  private readonly child: ChildProcessWithoutNullStreams;
  private pending: { resolve: (value: HookResponse) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | undefined;
  private buffer = '';
  private stderr = '';

  constructor(command: string, args: string[]) {
    this.child = spawn(command, args, { windowsHide: true });
    this.child.on('error', (error) => this.close(error));
    this.child.on('close', () => this.close(new Error(this.stderr.trim() || 'hook forward exited')));
    this.child.stdin.on('error', (error) => this.close(error));
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4_096);
    });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => this.read(chunk));
  }

  send(body: string, timeoutMs: number): Promise<HookResponse> {
    if (this.pending) return Promise.reject(new Error('an OpenCode hook is already in flight'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.close(new TimeoutError('hook forward timed out')), timeoutMs);
      this.pending = { resolve, reject, timer };
      this.child.stdin.write(body + '\n');
    });
  }

  private read(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_RESPONSE_BYTES) {
      this.close(new Error('hook forward output exceeded the output limit'));
      return;
    }
    const end = this.buffer.indexOf('\n');
    if (end === -1) return;
    const pending = this.pending;
    const line = this.buffer.slice(0, end);
    this.buffer = this.buffer.slice(end + 1);
    if (!pending || this.buffer.length > 0) {
      this.close(new Error('hook forward returned an unexpected response frame'));
      return;
    }
    this.pending = undefined;
    clearTimeout(pending.timer);
    let frame: { status?: unknown; body?: unknown; transportError?: unknown };
    try {
      frame = JSON.parse(line);
    } catch {
      pending.reject(new Error('hook forward returned an unreadable response'));
      return;
    }
    if (typeof frame.transportError === 'string') {
      pending.reject(new Error(frame.transportError));
    } else if (typeof frame.status === 'number' && typeof frame.body === 'string') {
      pending.resolve({ status: frame.status, body: frame.body });
    } else {
      pending.reject(new Error('hook forward returned an invalid response'));
    }
  }

  close(error: Error = new Error('hook forward closed')): void {
    if (this.closed) return;
    this.closed = true;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(error);
      this.pending = undefined;
    }
    this.child.kill('SIGKILL');
  }
}

export class GatewayClient {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly inFlight = new Set<Promise<unknown>>();
  private readonly transport: HookTransport;
  private readonly timeoutMs: number;

  constructor(transport: HookTransport, timeoutMs: number) {
    this.transport = transport;
    this.timeoutMs = timeoutMs;
  }

  /** Post one hook and wait for the gateway's verdict. Never rejects. */
  post(payload: Record<string, unknown>): Promise<HookOutcome> {
    const body = JSON.stringify(payload);
    const result = this.queue.then(() => this.deliver(body));
    this.queue = result;
    this.inFlight.add(result);
    void result.finally(() => this.inFlight.delete(result));
    return result;
  }

  /** Post an observability-only hook without waiting for it. */
  send(payload: Record<string, unknown>): void {
    void this.post(payload);
  }

  async flush(): Promise<void> {
    await Promise.all([...this.inFlight]);
  }

  close(): void {
    this.transport.close();
  }

  private async deliver(body: string): Promise<HookOutcome> {
    let response: HookResponse;
    try {
      response = await this.transport.send(body);
    } catch (error) {
      if (error instanceof TimeoutError) {
        return { kind: 'fault', origin: 'timeout', detail: `gateway did not respond within ${this.timeoutMs}ms` };
      }
      const detail = error instanceof Error ? error.message : String(error);
      return { kind: 'fault', origin: 'transport', detail: `gateway request failed: ${detail}` };
    }
    const parsed = parseJson(response.body);
    if (response.status >= 200 && response.status < 300) {
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { kind: 'fault', origin: 'response', detail: 'gateway returned a success body that is not a JSON object' };
      }
      return { kind: 'allow', body: parsed as { tool_call?: { tool_call_id?: unknown; input?: unknown } } };
    }
    const error = (parsed as { error?: { type?: unknown; reason?: unknown } } | null)?.error;
    if (response.status === 403 && error?.type === GUARDRAIL_REJECTION_TYPE && typeof error.reason === 'string') {
      return { kind: 'block', reason: error.reason };
    }
    return { kind: 'fault', origin: 'response', detail: `gateway returned HTTP ${response.status}` };
  }
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

export function faultBlockReason(toolName: string, fault: Extract<HookOutcome, { kind: 'fault' }>): string {
  return (
    `The NeMo Relay policy gateway could not authorize this ${toolName} call, so it was blocked ` +
    `rather than allowed through unchecked. This is an infrastructure fault, not a judgment about ` +
    `the request. Details: ${fault.detail}`
  );
}
