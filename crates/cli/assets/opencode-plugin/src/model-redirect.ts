// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Decides, per model request, whether OpenCode's provider call can go through the gateway.
 *
 * The gateway serves `/v1/...` routes and sends each to its configured upstream, so a request is
 * redirected only when its base URL is one of `upstreams` and ends in `/v1`. Anything else keeps
 * its own endpoint and produces no LLM span.
 */

const DEFAULT_BASE_URLS = new Map<string, string>([
  ['openai', 'https://api.openai.com/v1'],
  ['anthropic', 'https://api.anthropic.com/v1'],
]);

export type RedirectConfig = {
  gatewayUrl: string;
  mode: 'auto' | 'off';
  upstreams: readonly string[];
};

export type RedirectDecision =
  | { kind: 'redirect'; baseURL: string; upstream: string }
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
  if (!config.upstreams.some((upstream) => trimSlash(upstream) === original)) {
    return {
      kind: 'skip',
      code: 'upstream-mismatch',
      reason: `provider ${providerID} targets ${original}, which is not a gateway upstream`,
    };
  }
  return { kind: 'redirect', baseURL: `${config.gatewayUrl}/v1`, upstream: original };
}

function trimSlash(value: string): string {
  return value.replace(/\/+$/, '');
}
