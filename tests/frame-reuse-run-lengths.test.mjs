// Stale-run accounting: the tracker must say "how many frames in a row did
// the core re-present the same image" — that run length is what separates a
// paused emulator from one that is merely slow. The base counts are covered
// in frame-reuse-telemetry.test.mjs; this file drills the run-length edges.
import assert from "node:assert/strict";
import test from "node:test";

import {
  createFrameReuseTelemetry,
  frameReuseTelemetryPayload,
  recordSampledSourceFrame,
} from "../src/frame-reuse-telemetry.js";

function run(hashes) {
  const state = createFrameReuseTelemetry();
  for (const hash of hashes) recordSampledSourceFrame(state, hash);
  return frameReuseTelemetryPayload(state, 0);
}

test("a run that is still open shows up as both run-last and run-max", () => {
  const payload = run([0x1, 0x1, 0x1]);
  assert.equal(payload.sampledStaleFrameRunLast, 2, "two stale repeats after the first sample");
  assert.equal(payload.sampledStaleFrameRunMax, 2);
  assert.equal(payload.sampledStaleFrameRunLast, payload.sampledStaleFrameRunMax);
});

test("a short run inside a longer history is not forgotten by run-max", () => {
  // 3-stale run, then one fresh frame, then a 1-stale run
  const payload = run([0x1, 0x1, 0x1, 0x1, 0x2, 0x3, 0x3]);
  assert.equal(payload.sampledStaleFrameRunLast, 1);
  assert.equal(payload.sampledStaleFrameRunMax, 3, "the earlier longer run still holds the max");
});

test("alternating distinct frames keep both run counters at zero", () => {
  const payload = run([0x1, 0x2, 0x1, 0x2, 0x3]);
  assert.equal(payload.sampledUniqueFrameCount, 5);
  assert.equal(payload.sampledStaleFrameCount, 0);
  assert.equal(payload.sampledStaleFrameRunLast, 0);
  assert.equal(payload.sampledStaleFrameRunMax, 0);
});

test("a stale run that spans the transition back to the same hash still counts", () => {
  // 0x1 run, 0x2 unique, then 0x1 again: the first hash repeats but that is a
  // fresh unique frame after 0x2, not a continuation of the old stale run.
  const payload = run([0x1, 0x1, 0x2, 0x1]);
  assert.equal(payload.sampledUniqueFrameCount, 3, "0x1 opens, 0x2 interrupts, 0x1 returns");
  assert.equal(payload.sampledStaleFrameCount, 1);
  assert.equal(payload.sampledStaleFrameRunLast, 0);
  assert.equal(payload.sampledStaleFrameRunMax, 1);
});

test("hash values above 2^32 truncate through the unsigned normalization", () => {
  const state = createFrameReuseTelemetry();
  assert.equal(recordSampledSourceFrame(state, 0x1_0000_0001), true);
  assert.equal(state.lastHash, 1, "the bottom 32 bits are the identity");
  assert.equal(recordSampledSourceFrame(state, 1), true);
  assert.equal(state.sampledStaleFrameCount, 1, "so the low-bit hash matches as stale");
});
