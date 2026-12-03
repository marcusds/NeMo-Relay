// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { PROXY_TOKEN, settle, startPlugin, stubGateway } from './harness.mjs';

let gateway;
beforeEach(async () => {
  gateway = await stubGateway();
});
afterEach(async () => {
  await gateway.close();
});

test('a root session posts session, turn and tool boundaries in order', async () => {
  const host = await startPlugin(gateway);
  host.emit('session.created', { sessionID: 'ses_root' });
  host.emit('session.execution.started', { sessionID: 'ses_root' });
  await settle();
  const before = { tool: 'read', sessionID: 'ses_root', agent: 'build', messageID: 'msg_1', id: 'call_1', input: { filePath: 'a' } };
  await host.hook('tool.execute.before')(before);
  await host.hook('tool.execute.after')({
    ...before,
    status: 'completed',
    result: { content: [{ type: 'text', text: 'hello' }, { type: 'file', uri: 'data:...' }] },
  });
  host.emit('session.execution.succeeded', { sessionID: 'ses_root' });
  await settle();
  await host.cleanup();

  assert.deepEqual(gateway.names(), [
    'session_start',
    'execution_started',
    'tool_execute_before',
    'tool_execute_after',
    'execution_ended',
    'session_end',
  ]);
  assert.ok(gateway.posts.every((post) => post.session_id === 'ses_root' && !('subagent_id' in post)));
  assert.ok(gateway.headers.every((headers) => headers['x-nemo-relay-proxy-token'] === PROXY_TOKEN));
  const [toolStart, toolEnd, ended] = gateway.posts.slice(2, 5);
  assert.equal(toolStart.tool_call_id, 'call_1');
  assert.equal(toolStart.agent_type, 'build');
  assert.deepEqual(toolStart.input, { filePath: 'a' });
  assert.equal(toolEnd.status, 'success');
  assert.deepEqual(toolEnd.result, { text: 'hello' });
  assert.equal(ended.status, 'succeeded');
});

test('a child session is a subagent scope on its root session', async () => {
  const host = await startPlugin(gateway, {}, { ses_child: { parentID: 'ses_root' }, ses_root: {} });
  host.emit('session.execution.started', { sessionID: 'ses_root' });
  host.emit('session.created', { sessionID: 'ses_child', parentID: 'ses_root' });
  host.emit('session.execution.started', { sessionID: 'ses_child' });
  await settle();
  const call = { tool: 'grep', sessionID: 'ses_child', agent: 'explore', messageID: 'msg_2', id: 'call_2', input: {} };
  await host.hook('tool.execute.before')(call);
  await host.hook('tool.execute.after')({ ...call, status: 'error', error: { message: 'no match' } });
  host.emit('session.execution.interrupted', { sessionID: 'ses_child', reason: 'user' });
  await settle();
  await host.cleanup();

  const child = gateway.posts.filter((post) => post.subagent_id === 'ses_child');
  assert.deepEqual(child.map((post) => post.hook_event_name), [
    'subagent_start',
    'tool_execute_before',
    'tool_execute_after',
    'subagent_end',
  ]);
  assert.ok(child.every((post) => post.session_id === 'ses_root'));
  assert.equal(child[2].status, 'error');
  assert.deepEqual(child[2].result, { error: 'no match' });
  assert.equal(child[3].status, 'interrupted');
  assert.equal(child[3].reason, 'user');
  assert.equal(gateway.names().filter((name) => name === 'session_start').length, 1);
});

test('a child session found only through session.get still nests under its root', async () => {
  const host = await startPlugin(gateway, {}, { ses_grandchild: { parentID: 'ses_child' }, ses_child: { parentID: 'ses_root' }, ses_root: {} });
  await host.hook('tool.execute.before')({ tool: 'read', sessionID: 'ses_grandchild', agent: 'general', messageID: 'm', id: 'c', input: {} });
  await host.cleanup();

  const gated = gateway.posts.find((post) => post.hook_event_name === 'tool_execute_before');
  assert.equal(gated.session_id, 'ses_root');
  assert.equal(gated.subagent_id, 'ses_grandchild');
});

test('execution failures, compactions and deletion are forwarded without token usage', async () => {
  const host = await startPlugin(gateway);
  host.emit('session.created', { sessionID: 'ses_root' });
  host.emit('session.step.ended', { sessionID: 'ses_root', tokens: { input: 10, output: 5 }, cost: 0.01 });
  host.emit('session.usage.recorded', { sessionID: 'ses_root', source: 'title', tokens: { input: 1, output: 1 } });
  host.emit('session.compaction.started', { sessionID: 'ses_root', reason: 'auto' });
  host.emit('session.compaction.ended', { sessionID: 'ses_root', reason: 'auto', tokens: { input: 3, output: 2 } });
  host.emit('session.execution.failed', { sessionID: 'ses_root', error: { type: 'provider', message: 'rate limited' } });
  host.emit('session.deleted', { sessionID: 'ses_root' });
  await settle();
  await host.cleanup();

  assert.deepEqual(gateway.names(), [
    'session_start',
    'compaction_started',
    'compaction_ended',
    'execution_ended',
    'session_end',
  ]);
  assert.ok(gateway.posts.every((post) => !('tokens' in post) && !('cost' in post)));
  assert.deepEqual(gateway.posts[3].error, { type: 'provider', message: 'rate limited' });
  assert.equal(gateway.posts[4].reason, 'deleted');
});
