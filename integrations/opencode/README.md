<!--
SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
SPDX-License-Identifier: Apache-2.0
-->

# NeMo Relay OpenCode Plugin

An OpenCode 2.x plugin that reports sessions, turns, subagents, and tool calls
to a NeMo Relay gateway, gates tool calls on Relay policy, and points model
requests at the gateway.

The source lives in `crates/cli/assets/opencode-plugin`, next to the pi
extension; this directory links to it and holds the tests. Usage is documented in
[docs/nemo-relay-cli/opencode.mdx](../../docs/nemo-relay-cli/opencode.mdx).

```sh
just test-opencode
```
