// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import type { SessionInfo } from './opencode-types.ts';

/** A child session (`parentID` set) is a subagent of its root session. */
export type SessionOwner = { root: string; subagent?: string };

const MAX_DEPTH = 16;

export class SessionTree {
  private readonly owners = new Map<string, Promise<SessionOwner>>();
  private readonly lookup: (sessionID: string) => Promise<SessionInfo>;

  constructor(lookup: (sessionID: string) => Promise<SessionInfo>) {
    this.lookup = lookup;
  }

  /** Record a parent learned from `session.created`, saving a lookup later. */
  prime(sessionID: string, parentID: string | undefined): void {
    if (this.owners.has(sessionID)) return;
    this.owners.set(
      sessionID,
      parentID ? this.resolve(parentID).then((parent) => ({ root: parent.root, subagent: sessionID })) : Promise.resolve({ root: sessionID }),
    );
  }

  resolve(sessionID: string, depth = 0): Promise<SessionOwner> {
    const known = this.owners.get(sessionID);
    if (known) return known;
    const owner = this.walk(sessionID, depth).catch((): SessionOwner => {
      this.owners.delete(sessionID);
      return { root: sessionID };
    });
    this.owners.set(sessionID, owner);
    return owner;
  }

  forget(sessionID: string): void {
    this.owners.delete(sessionID);
  }

  private async walk(sessionID: string, depth: number): Promise<SessionOwner> {
    if (depth >= MAX_DEPTH) return { root: sessionID };
    const info = await this.lookup(sessionID);
    if (!info.parentID) return { root: sessionID };
    const parent = await this.resolve(info.parentID, depth + 1);
    return { root: parent.root, subagent: sessionID };
  }
}
