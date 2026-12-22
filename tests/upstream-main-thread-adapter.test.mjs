// Copyright 2026 wasm-dolphin contributors
// SPDX-License-Identifier: GPL-2.0-or-later

import assert from "node:assert/strict";
import test from "node:test";

import { UpstreamMainThreadAdapter } from "../src/upstream-main-thread-adapter.js";

test("OGL visual FPS is a rate over time and drops to zero when swaps stop", (t) => {
  let now = 1000;
  let swaps = 100;
  t.mock.method(performance, "now", () => now);
  const adapter = new UpstreamMainThreadAdapter();
  adapter.api = {
    frameWidth: () => 640,
    frameHeight: () => 480,
    getFrame: () => 0,
    getCoreTicks: () => 0,
    getVideoStats: () => `ogl_swap:${swaps}`
  };
  const advance = (milliseconds, newSwaps) => {
    now += milliseconds;
    swaps += newSwaps;
    adapter.refreshStats();
  };

  adapter.refreshStats();
  for (let poll = 0; poll < 10; poll += 1) advance(100, 6);
  assert.equal(adapter.visualChangeFps, 60);

  advance(1000, 0);
  assert.equal(adapter.visualChangeFps, 0);

  // A new core restarts the counter.
  swaps = 1;
  advance(100, 0);
  advance(1000, 30);
  assert.equal(adapter.visualChangeFps, 30);
});
