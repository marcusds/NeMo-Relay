// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

//! OpenCode identity; its hooks come from the Relay plugin in `assets/opencode-plugin`.

use semver::Version;

use super::AgentDescriptor;

pub(super) const DESCRIPTOR: AgentDescriptor = AgentDescriptor {
    argument: "opencode",
    install_argument: "opencode",
    label: "OpenCode",
    executable: "opencode",
    hook_path: "/hooks/opencode",
    version_product: "OpenCode",
    minimum_version: (2, 0, 23),
    hook_events: &[
        "session_start",
        "session_end",
        "execution_started",
        "execution_ended",
        "subagent_start",
        "subagent_end",
        "tool_execute_before",
        "tool_execute_after",
        "compaction_started",
        "compaction_ended",
        "compaction_failed",
        // Plugin-only mark explaining why model traffic was or wasn't redirected.
        "model_redirect",
    ],
    capped_hook_events: (&[], 0),
};

/// `opencode --version` prints `opencode v2.4.4`; a bare semver is accepted too.
pub(super) fn parse_version(raw: &str) -> Option<Version> {
    let raw = raw.trim();
    let raw = raw.strip_prefix("opencode").map_or(raw, str::trim_start);
    Version::parse(raw.strip_prefix('v').unwrap_or(raw)).ok()
}

#[cfg(test)]
#[path = "../../../tests/coverage/agents/opencode_tests.rs"]
mod tests;
