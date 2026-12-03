#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

// Test double for `nemo-relay hook-forward opencode --pi-extension-stream`. Rust tests cover the
// real authentication; this keeps the plugin's transport tests independent of a compiled CLI.
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
if (args[0] !== 'hook-forward' || args[1] !== 'opencode' || !args.includes('--pi-extension-stream')) {
  throw new Error(`unexpected arguments: ${args.join(' ')}`);
}
const gateway = args[args.indexOf('--gateway-url') + 1];
const client = args[args.indexOf('--pi-extension-client') + 1];
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  try {
    const response = await fetch(`${gateway}/hooks/opencode`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-fixture-client': client, 'x-fixture-pid': String(process.pid) },
      body: line,
    });
    console.log(JSON.stringify({ status: response.status, body: await response.text() }));
  } catch (error) {
    console.log(JSON.stringify({ transportError: String(error) }));
  }
}
