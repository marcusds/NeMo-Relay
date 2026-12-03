// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { startPlugin, stubGateway } from './harness.mjs';

const fixture = fileURLToPath(new URL('./fixtures/hook-forward.mjs', import.meta.url));

test('without a proxy token hooks go through one long-lived hook-forward process', async () => {
  const gateway = await stubGateway();
  gateway.replyWith({
    status: 403,
    payload: { error: { type: 'nemo_relay_guardrail_rejected', reason: 'blocked' } },
  });
  const host = await startPlugin(gateway, { proxyToken: undefined, relayCommand: fixture });
  host.emit('session.execution.started', { sessionID: 'ses_root' });
  await new Promise((resolve) => setTimeout(resolve, 50));
  await assert.rejects(
    host.hook('tool.execute.before')({ tool: 'bash', sessionID: 'ses_root', agent: 'build', messageID: 'm', id: 'c', input: {} }),
    { message: 'blocked' },
  );
  await host.cleanup();
  await gateway.close();

  assert.deepEqual(gateway.names(), ['session_start', 'execution_started', 'tool_execute_before', 'session_end']);
  assert.equal(new Set(gateway.headers.map((headers) => headers['x-fixture-pid'])).size, 1);
  assert.equal(new Set(gateway.headers.map((headers) => headers['x-fixture-client'])).size, 1);
  assert.ok(gateway.headers.every((headers) => !('x-nemo-relay-proxy-token' in headers)));
});

test('the http transport refuses to start without a proxy token', async () => {
  await assert.rejects(startPlugin({ url: 'http://127.0.0.1:1' }, { proxyToken: undefined, transport: 'http' }), /requires a proxy token/);
});
