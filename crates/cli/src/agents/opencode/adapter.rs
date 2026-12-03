// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

use axum::http::HeaderMap;
use serde_json::{Value, json};

use crate::agents::shared::adapters::{
    AdapterOutcome, ClassificationRules, OPENCODE_PAYLOAD_EXTRACTOR, classify,
};
use crate::events::AgentKind;

/// Normalizes OpenCode plugin hook payloads and returns the response the plugin expects.
///
/// OpenCode 2.x has no hook-command configuration; these names are the Relay plugin's own
/// translation of OpenCode's in-process plugin hooks and session events:
///
/// - `session_start`/`session_end` bound a *root* session. OpenCode has no shutdown event for a
///   session, so the plugin posts `session_end` on `session.deleted` and on plugin teardown.
/// - `execution_started`/`execution_ended` come from `session.execution.*` on the root session
///   and are the turn boundary: one execution is one prompt run to idle, however many model steps
///   it takes.
/// - `subagent_start`/`subagent_end` are the same execution events on a child session (one with a
///   `parentID`). The plugin posts them against the root session with the child session id as
///   `subagent_id`, so a subagent's tools and model calls nest under one subagent scope.
/// - `tool_execute_before` is the gating hook. It is posted from `tool.hook("execute.before")`,
///   whose `input` is mutable. In OpenCode 2.4.4 a rejected hook becomes the call's tool error;
///   2.0.23 treats it as a defect that fails the step.
/// - `compaction_ended` is a completed compaction; `compaction_started` and
///   `compaction_failed` stay marks.
///
/// The response follows pi's wire contract, so the routes finish it with
/// `pi::response_with_effects`.
pub(crate) fn adapt(payload: Value, headers: &HeaderMap) -> AdapterOutcome {
    let events = classify(
        &payload,
        headers,
        &OPENCODE_PAYLOAD_EXTRACTOR,
        &ClassificationRules {
            kind: AgentKind::OpenCode,
            agent_start: &["session_start"],
            agent_end: &["session_end"],
            subagent_start: &["subagent_start"],
            subagent_end: &["subagent_end"],
            tool_start: &["tool_execute_before"],
            tool_end: &["tool_execute_after"],
            turn_start: &["execution_started"],
            turn_end: &["execution_ended"],
            compaction: &["compaction_ended"],
        },
    );
    AdapterOutcome {
        events,
        response: json!({}),
    }
}
