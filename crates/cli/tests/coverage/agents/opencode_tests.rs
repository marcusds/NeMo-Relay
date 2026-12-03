// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

use super::*;

#[test]
fn parses_prefixed_and_bare_version_output() {
    assert_eq!(
        parse_version("opencode v2.4.4"),
        Some(Version::new(2, 4, 4))
    );
    assert_eq!(parse_version("v2.0.23\n"), Some(Version::new(2, 0, 23)));
    assert_eq!(parse_version("2.0.29"), Some(Version::new(2, 0, 29)));
    assert_eq!(parse_version("opencode"), None);
    assert_eq!(parse_version(""), None);
}

#[test]
fn hook_events_inventory_matches_what_the_plugin_posts() {
    let mut declared = DESCRIPTOR.hook_events.to_vec();
    declared.sort_unstable();
    assert_eq!(
        declared,
        [
            "compaction_ended",
            "compaction_failed",
            "compaction_started",
            "execution_ended",
            "execution_started",
            "model_redirect",
            "session_end",
            "session_start",
            "subagent_end",
            "subagent_start",
            "tool_execute_after",
            "tool_execute_before",
        ]
    );
}
