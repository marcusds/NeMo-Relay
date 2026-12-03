// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The slice of the OpenCode 2.x plugin API this plugin uses, declared structurally so the
 * plugin carries no runtime or type dependency on `@opencode/plugin`. Checked against the
 * `@opencode/plugin` promise API of 2.0.23 and 2.4.4, where these members are identical.
 */

export type ModelRef = { readonly id: string; readonly providerID: string };

export type RequestKind = 'primary' | 'compaction' | 'title' | 'generate';

export type ModelRequestEvent = {
  readonly sessionID: string;
  readonly agent: string;
  readonly model: ModelRef;
  readonly kind: RequestKind;
  baseURL?: string;
  headers: Record<string, string>;
};

export type ToolBeforeEvent = {
  tool: string;
  readonly sessionID: string;
  readonly agent: string;
  readonly messageID: string;
  readonly id: string;
  /** Present from 2.4: whether the call runs inside code mode's `execute` tool. */
  readonly codemode?: boolean;
  input: unknown;
};

export type ToolResult = {
  readonly output?: unknown;
  readonly content?: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
  readonly metadata?: Record<string, unknown>;
};

export type ToolAfterEvent = {
  readonly tool: string;
  readonly sessionID: string;
  readonly agent: string;
  readonly messageID: string;
  readonly id: string;
  readonly codemode?: boolean;
  readonly input: unknown;
} & (
  | { readonly status: 'completed'; readonly result: ToolResult }
  | { readonly status: 'error'; readonly error: { readonly message?: string } }
);

export type Registration = { readonly dispose: () => Promise<void> };

export type SessionInfo = { readonly id: string; readonly parentID?: string; readonly agent?: string };

export type OpenCodeEvent = { readonly type: string; readonly data?: Record<string, unknown> };

export type PluginContext = {
  readonly session: {
    readonly get: (input: { readonly sessionID: string }) => Promise<SessionInfo>;
    readonly hook: (
      name: 'model.request',
      callback: (event: ModelRequestEvent) => Promise<void> | void,
    ) => Promise<Registration>;
  };
  readonly tool: {
    readonly hook: {
      (name: 'execute.before', callback: (event: ToolBeforeEvent) => Promise<void> | void): Promise<Registration>;
      (name: 'execute.after', callback: (event: ToolAfterEvent) => Promise<void> | void): Promise<Registration>;
    };
  };
  readonly event: {
    readonly subscribe: (options?: { readonly signal?: AbortSignal }) => AsyncIterable<OpenCodeEvent>;
  };
};

export type Cleanup = () => Promise<void> | void;

export type Plugin = {
  readonly id: string;
  readonly setup: (context: PluginContext) => Promise<Cleanup | void> | Cleanup | void;
};
