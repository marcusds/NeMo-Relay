// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

use axum::http::HeaderMap;
use serde_json::{Value, json};

use crate::agents::shared::adapters::{
    AdapterOutcome, ClassificationRules, OPENCODE_PAYLOAD_EXTRACTOR, classify,
};
use crate::events::AgentKind;

/// Responses follow pi's wire contract, finished by `pi::response_with_effects`.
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
