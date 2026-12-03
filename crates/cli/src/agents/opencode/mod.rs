// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

//! OpenCode coding-agent identity.
//!
//! OpenCode 2.x reports lifecycle and tool activity only to in-process plugins, so hook calls
//! originate inside the Relay OpenCode plugin (`assets/opencode-plugin`) and post to
//! `/hooks/opencode`. The plugin is loaded by whatever embeds OpenCode, so Relay has no
//! launcher, installer or doctor for it yet.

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
        // Not an OpenCode hook name: posted once per session and provider after the plugin
        // decides whether to point model traffic at the gateway, so a trace with no LLM spans
        // carries its own reason.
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
