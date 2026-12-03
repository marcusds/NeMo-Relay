// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import { PROXY_TOKEN_HEADER } from './gateway-client.ts';

/**
 * Decides, per model request, whether OpenCode's provider call can go through the gateway.
 *
 * OpenCode resolves a base URL per provider and lets `session.hook("model.request")` replace
 * it. The gateway serves `/v1/chat/completions`, `/v1/responses` and `/v1/messages` and sends
 * each to one upstream, so a request is redirected only when the gateway is known to reach the
 * provider it was going to:
 *
 * - with the run's proxy credential, the original base URL is named in
 *   `x-nemo-relay-upstream-base-url` and the gateway forwards there;
 * - without it, only a base URL listed in `upstreams` (the gateway's configured upstreams) is
 *   redirected.
 *
 * Only a base URL ending in `/v1` is redirected, because the gateway's routes are `/v1/...`;
 * anything else keeps its own endpoint and produces no LLM span.
 */

export const UPSTREAM_BASE_URL_HEADER = 'x-nemo-relay-upstream-base-url';

const DEFAULT_BASE_URLS = new Map<string, string>([
  ['openai', 'https://api.openai.com/v1'],
  ['anthropic', 'https://api.anthropic.com/v1'],
]);

export type RedirectConfig = {
  gatewayUrl: string;
  mode: 'auto' | 'off';
  proxyToken?: string;
  upstreams: readonly string[];
};

export type RedirectDecision =
  | { kind: 'redirect'; baseURL: string; headers: Record<string, string>; upstream: string }
  | { kind: 'skip'; code: 'disabled' | 'unknown-upstream' | 'already-redirected' | 'unsupported-path' | 'upstream-mismatch'; reason: string };

export function decideRedirect(config: RedirectConfig, providerID: string, baseURL: string | undefined): RedirectDecision {
  if (config.mode === 'off') return { kind: 'skip', code: 'disabled', reason: 'model redirection is disabled' };
  const original = trimSlash(baseURL ?? DEFAULT_BASE_URLS.get(providerID) ?? '');
  if (!original) {
    return { kind: 'skip', code: 'unknown-upstream', reason: `provider ${providerID} has no base URL to redirect` };
  }
  if (original.startsWith(config.gatewayUrl)) {
    return { kind: 'skip', code: 'already-redirected', reason: `provider ${providerID} already targets the gateway` };
  }
  let url: URL;
  try {
    url = new URL(original);
  } catch {
    return { kind: 'skip', code: 'unknown-upstream', reason: `provider ${providerID} base URL is not absolute` };
  }
  if (!url.pathname.replace(/\/+$/, '').endsWith('/v1') || url.search || url.hash) {
    return {
      kind: 'skip',
      code: 'unsupported-path',
      reason: `provider ${providerID} base URL ${original} does not end in /v1, which the gateway's routes require`,
    };
  }
  const headers: Record<string, string> = {};
  if (config.proxyToken) {
    headers[PROXY_TOKEN_HEADER] = config.proxyToken;
    headers[UPSTREAM_BASE_URL_HEADER] = original;
  } else if (!config.upstreams.some((upstream) => trimSlash(upstream) === original)) {
    return {
      kind: 'skip',
      code: 'upstream-mismatch',
      reason: `provider ${providerID} targets ${original}, which is not a gateway upstream, and no proxy credential is available to name it`,
    };
  }
  return { kind: 'redirect', baseURL: `${config.gatewayUrl}/v1`, headers, upstream: original };
}

function trimSlash(value: string): string {
  return value.replace(/\/+$/, '');
}
