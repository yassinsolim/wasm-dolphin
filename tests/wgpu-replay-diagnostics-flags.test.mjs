// The feature flags and the op metrics ledger: strict "1"/"0" parsing for
// every ?wgpu* switch (with tristate defaults where the code has one), and
// a replay metrics sampler that only bills timed samples against the means
import assert from "node:assert/strict";
import test from "node:test";

import {
  WGPU_REPLAY_OP_NAMES,
  createWgpuReplayOpMetrics,
  requestedWgpuReplayDiagnostics,
  requestedWgpuDeepReplayDiagnostics,
  requestedWgpuLoadEpochFence,
  requestedWgpuDetachedPresenter,
  requestedWgpuReplayPump,
  requestedWgpuStateCache,
  requestedWgpuUboCache,
  requestedWgpuUboMetrics,
  requestedWgpuVpDiag,
  requestedWgpuUniformFast,
} from "../src/wgpu-replay-diagnostics.js";

test("every strict flag is on with =1 and off with anything else", () => {
  const strict = [
    requestedWgpuReplayDiagnostics,
    requestedWgpuDeepReplayDiagnostics,
    requestedWgpuLoadEpochFence,
    requestedWgpuDetachedPresenter,
    requestedWgpuUboMetrics,
    requestedWgpuVpDiag,
    requestedWgpuUniformFast,
  ];
  const keys = [
    "wgpuclassify",
    "wgpudeepdiag",
    "wgpuloadfence",
    "wgpudetached",
    "wgpuubometrics",
    "wgpuvpdiag",
    "wgpuuniformfast",
  ];
  for (const [i, flag] of strict.entries()) {
    const key = keys[i];
    assert.equal(flag(`?wgpupump=1&${key}=1`), true, key);
    assert.equal(flag(`?${key}=0`), false, key);
    assert.equal(flag(`?${key}=on`), false, `only the exact 1 counts: ${key}`);
    assert.equal(flag(""), false, key);
  }
});

test("the pump and cache flags are tri-state: explicit, or the caller default", () => {
  assert.equal(requestedWgpuReplayPump("?wgpupump=1", true), true);
  assert.equal(requestedWgpuReplayPump("?wgpupump=0", true), false, "0 wins over the default");
  assert.equal(requestedWgpuReplayPump("?other=2", true), true);
  assert.equal(requestedWgpuReplayPump("?other=2", false), false);
  assert.equal(requestedWgpuStateCache("?wgpustatecache=1", false), true);
  assert.equal(requestedWgpuUboCache("?wgpuubocache=0", true), false);
});

test("replay metrics refuse unknown ops and clamp junk timings", () => {
  const m = createWgpuReplayOpMetrics();
  assert.equal(m.recordReplay(WGPU_REPLAY_OP_NAMES.length, 5), false, "an op past the end is refused");
  assert.equal(m.recordReplay(-1, 5), false);
  assert.equal(m.recordReplay(0, -2), true, "a negative time clamps to zero, not an error");
  assert.equal(m.recordReplay(0, NaN), true);
  const state = m.snapshot();
  assert.equal(state.histogram[0], 2, "both calls counted");
  assert.equal(state.replayCpuSampleTotalMs[0], 0, "both timings clamped to zero");
  assert.equal(state.schema, "wasm-dolphin.wgpu-replay-op-metrics.v1");
  assert.equal(state.names.length, WGPU_REPLAY_OP_NAMES.length);
});

test("begin/finish pairs time only the samples the period asks for", () => {
  let tick = 0;
  const m = createWgpuReplayOpMetrics({ replayTimingSamplePeriod: 2, now: () => 100 + ++tick * 10 });
  assert.equal(m.beginReplay(WGPU_REPLAY_OP_NAMES.length), null);
  const first = m.beginReplay(1);
  assert.notEqual(first, null, "the first replay is always sampled");
  m.finishReplay(1, first);
  // with period 2 the sample points are count 1 and every even count after:
  // 2, 4, 6... so the second and fourth are sampled, the third is not
  m.beginReplay(1);
  m.finishReplay(1, first === null ? null : 2); // count 2 is a sample point
  const third = m.beginReplay(1);
  assert.equal(third, null, "count 3 is not a sample point");
  assert.equal(m.finishReplay(1, third), false, "finishing an un-timed replay is a no-op");
  const state = m.snapshot();
  assert.equal(state.histogram[1], 3, "all three replays counted as work");
  assert.equal(state.replayTimingSampleCounts[1], 2, "counts 1 and 2 were timed");
});
