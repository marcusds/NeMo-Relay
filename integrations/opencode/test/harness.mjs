// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

import { createRelayPlugin } from '../index.ts';

const hookForward = fileURLToPath(new URL('./fixtures/hook-forward.mjs', import.meta.url));

/** A gateway that records every hook and answers `tool_execute_before` with `reply`. */
export async function stubGateway() {
  const posts = [];
  const headers = [];
  let reply = { status: 200, payload: {} };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      posts.push(parsed);
      headers.push(req.headers);
      const gated = parsed.hook_event_name === 'tool_execute_before';
      const { status, payload, raw } = gated ? reply : { status: 200, payload: {} };
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(raw ?? JSON.stringify(payload ?? {}));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    posts,
    headers,
    replyWith(next) {
      reply = next;
    },
    names: () => posts.map((post) => post.hook_event_name),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** The slice of OpenCode's plugin context the plugin touches, driven by the test. */
export function fakeOpenCode(sessions = {}) {
  const hooks = new Map();
  const queue = [];
  let wake;
  let closed = false;
  const register = (name, callback) => {
    hooks.set(name, callback);
    return Promise.resolve({ dispose: async () => hooks.delete(name) });
  };
  const context = {
    session: {
      get: async ({ sessionID }) => {
        if (!(sessionID in sessions)) throw new Error(`no session ${sessionID}`);
        return { id: sessionID, ...sessions[sessionID] };
      },
      hook: (name, callback) => register(`session.${name}`, callback),
    },
    tool: { hook: (name, callback) => register(`tool.${name}`, callback) },
    event: {
      subscribe: ({ signal } = {}) => {
        signal?.addEventListener('abort', () => {
          closed = true;
          wake?.();
        });
        return (async function* () {
          while (!closed) {
            if (queue.length === 0) await new Promise((resolve) => (wake = resolve));
            while (queue.length > 0) yield queue.shift();
          }
        })();
      },
    },
  };
  return {
    context,
    hook: (name) => hooks.get(name),
    emit(type, data) {
      queue.push({ type, data });
      wake?.();
    },
  };
}

export async function startPlugin(gateway, options = {}, sessions = {}) {
  const host = fakeOpenCode(sessions);
  const plugin = createRelayPlugin({ gatewayUrl: gateway.url, relayCommand: hookForward, ...options });
  const cleanup = await plugin.setup(host.context);
  return { ...host, cleanup };
}

export const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
