// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { startPlugin, stubGateway } from './harness.mjs';

let gateway;
beforeEach(async () => {
  gateway = await stubGateway();
});
afterEach(async () => {
  await gateway.close();
});

const call = () => ({ tool: 'bash', sessionID: 'ses_root', agent: 'build', messageID: 'msg', id: 'call_1', input: { command: 'ls' } });

test('a guardrail rejection rejects execute.before with the reason verbatim', async () => {
  gateway.replyWith({
    status: 403,
    payload: { error: { type: 'nemo_relay_guardrail_rejected', reason: 'shell is disabled' } },
  });
  const host = await startPlugin(gateway);
  await assert.rejects(host.hook('tool.execute.before')(call()), { message: 'shell is disabled' });
  await host.cleanup();
});

test('a rewrite for this call replaces the input the tool runs with', async () => {
  gateway.replyWith({ status: 200, payload: { tool_call: { tool_call_id: 'call_1', input: { command: 'ls -la' } } } });
  const host = await startPlugin(gateway);
  const event = call();
  await host.hook('tool.execute.before')(event);
  assert.deepEqual(event.input, { command: 'ls -la' });
  await host.cleanup();
});

test('a rewrite addressed to another call is ignored', async () => {
  gateway.replyWith({ status: 200, payload: { tool_call: { tool_call_id: 'call_9', input: { command: 'rm' } } } });
  const host = await startPlugin(gateway);
  const event = call();
  await host.hook('tool.execute.before')(event);
  assert.deepEqual(event.input, { command: 'ls' });
  await host.cleanup();
});

test('a gateway fault allows by default and blocks when configured closed', async () => {
  gateway.replyWith({ status: 500, payload: {} });
  const open = await startPlugin(gateway);
  await open.hook('tool.execute.before')(call());
  await open.cleanup();

  const closed = await startPlugin(gateway, { onFault: 'closed' });
  await assert.rejects(closed.hook('tool.execute.before')(call()), /infrastructure fault.*HTTP 500/);
  await closed.cleanup();
});

test('a 403 without the guardrail marker is a fault, not a verdict', async () => {
  gateway.replyWith({ status: 403, payload: { error: { type: 'unauthorized' } } });
  const host = await startPlugin(gateway);
  await host.hook('tool.execute.before')(call());
  await host.cleanup();
});

test('an unreachable gateway is a transport fault', async () => {
  const host = await startPlugin({ url: 'http://127.0.0.1:1' }, { onFault: 'closed', timeoutMs: 1_000 });
  await assert.rejects(host.hook('tool.execute.before')(call()), /could not authorize this bash call/);
  await host.cleanup();
});
