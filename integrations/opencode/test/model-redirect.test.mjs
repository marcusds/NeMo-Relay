// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { decideRedirect } from '../src/model-redirect.ts';
import { PROXY_TOKEN, startPlugin, stubGateway } from './harness.mjs';

let gateway;
beforeEach(async () => {
  gateway = await stubGateway();
});
afterEach(async () => {
  await gateway.close();
});

const request = (overrides = {}) => ({
  sessionID: 'ses_root',
  agent: 'build',
  model: { id: 'gpt-5', providerID: 'openai' },
  kind: 'primary',
  headers: {},
  ...overrides,
});

test('with a proxy token the provider endpoint is named and the session is tagged', async () => {
  const host = await startPlugin(gateway);
  const event = request({ baseURL: 'https://integrate.api.nvidia.com/v1/' });
  await host.hook('session.model.request')(event);
  await host.cleanup();

  assert.equal(event.baseURL, `${gateway.url}/v1`);
  assert.deepEqual(event.headers, {
    'x-nemo-relay-proxy-token': PROXY_TOKEN,
    'x-nemo-relay-upstream-base-url': 'https://integrate.api.nvidia.com/v1',
    'x-nemo-relay-session-id': 'ses_root',
  });
  const report = gateway.posts.find((post) => post.hook_event_name === 'model_redirect');
  assert.equal(report.redirected, true);
  assert.equal(report.request_kind, 'primary');
});

test('a subagent request carries the subagent header', async () => {
  const host = await startPlugin(gateway, {}, { ses_child: { parentID: 'ses_root' }, ses_root: {} });
  const event = request({ sessionID: 'ses_child', model: { id: 'claude', providerID: 'anthropic' } });
  await host.hook('session.model.request')(event);
  await host.cleanup();

  assert.equal(event.baseURL, `${gateway.url}/v1`);
  assert.equal(event.headers['x-nemo-relay-upstream-base-url'], 'https://api.anthropic.com/v1');
  assert.equal(event.headers['x-nemo-relay-session-id'], 'ses_root');
  assert.equal(event.headers['x-nemo-relay-subagent-id'], 'ses_child');
});

test('a skipped request is left untouched and sends nothing Relay-specific upstream', async () => {
  const host = await startPlugin(gateway, { redirect: 'off' });
  const event = request({ baseURL: 'https://api.openai.com/v1' });
  await host.hook('session.model.request')(event);
  await host.cleanup();

  assert.equal(event.baseURL, 'https://api.openai.com/v1');
  assert.deepEqual(event.headers, {});
  const report = gateway.posts.find((post) => post.hook_event_name === 'model_redirect');
  assert.equal(report.redirected, false);
  assert.equal(report.code, 'disabled');
});

test('the redirect decision is reported once per session, provider and request kind', async () => {
  const host = await startPlugin(gateway);
  for (const kind of ['primary', 'primary', 'title', 'compaction', 'compaction']) {
    await host.hook('session.model.request')(request({ kind }));
  }
  await host.cleanup();

  const reports = gateway.posts.filter((post) => post.hook_event_name === 'model_redirect');
  assert.deepEqual(reports.map((report) => report.request_kind), ['primary', 'title', 'compaction']);
});

test('without a proxy token only a configured gateway upstream is redirected', () => {
  const config = { gatewayUrl: 'http://127.0.0.1:4040', mode: 'auto', upstreams: ['https://api.openai.com/v1/'] };
  assert.deepEqual(decideRedirect(config, 'openai', undefined), {
    kind: 'redirect',
    baseURL: 'http://127.0.0.1:4040/v1',
    headers: {},
    upstream: 'https://api.openai.com/v1',
  });
  assert.equal(decideRedirect(config, 'nvidia', 'https://integrate.api.nvidia.com/v1').code, 'upstream-mismatch');
});

test('endpoints the gateway cannot route keep their own base URL', () => {
  const config = { gatewayUrl: 'http://127.0.0.1:4040', mode: 'auto', upstreams: [], proxyToken: 't' };
  assert.equal(decideRedirect(config, 'azure', 'https://x.openai.azure.com/openai').code, 'unsupported-path');
  assert.equal(decideRedirect(config, 'custom', undefined).code, 'unknown-upstream');
  assert.equal(decideRedirect(config, 'openai', 'http://127.0.0.1:4040/v1').code, 'already-redirected');
  assert.equal(decideRedirect(config, 'openai', 'https://api.openai.com/v1?x=1').code, 'unsupported-path');
});
