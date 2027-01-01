// The latency tracker's sample statistics: the p95 calculation, the 60-second
// age window, and the visual-baseline update that keeps a re-presented
// baseline frame from being counted as input-caused motion. The apply → poll
// → distinct-frame correlation is covered in input-latency-telemetry.test.mjs;
// these pin the statistical edges.
import assert from "node:assert/strict";
import test from "node:test";

import { createInputVisibleLatencyTracker } from "../src/input-latency-telemetry.js";

function trackerWithAges(ages) {
  let now = 0;
  const tracker = createInputVisibleLatencyTracker({
    enabled: true,
    now: () => now,
  });
  const applied = [];
  for (const age of ages) {
    now = age; // sentAt = now - age
    const generation = applied.length + 1;
    tracker.recordApplied({
      generation,
      inputMask: 1,
      sentAtEpochMs: now - age + age,
      baselinePollCount: 0,
      baselineVisualHash: 0,
    });
    // wait: sentAtEpochMs set to same 'now' would give age 0. Instead set
    // sentAt such that the apply age equals the target.
    applied.push({ generation, applyAge: age });
  }
  return tracker;
}

// recordApplied computes applyAge = now - sentAtEpochMs, so drive it directly:
function makeTracker() {
  let now = 10_000;
  const tracker = createInputVisibleLatencyTracker({ enabled: true, now: () => now });
  const apply = (age) => {
    tracker.recordApplied({
      generation: 0x10 + appliedCount(),
      inputMask: 1,
      sentAtEpochMs: now - age,
      baselinePollCount: 0,
      baselineVisualHash: 1,
    });
  };
  let applied = 0;
  function appliedCount() {
    return applied;
  }
  const originalApply = apply;
  return { tracker, apply: (age) => { originalApply(age); applied += 1; } };
}

test("the apply-age window rejects anything past 60 seconds instead of skewing percentiles", () => {
  const { tracker, apply } = makeTracker();
  apply(500);
  apply(61_000); // outside the age window: recorded but never sampled
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.appliedCount, 2);
  assert.equal(snapshot.applyAgeLastMs, 500, "the last in-window age wins");
  assert.equal(snapshot.applyAgeP95Ms, 500, "the out-of-window age never enters the distribution");
});

test("p95 lands on the ceiling of the ordered sample, not the floor", () => {
  const { tracker, apply } = makeTracker();
  // 4 samples: 10, 20, 30, 40 ms → ceil(4 * 0.95) = ceil(3.8) = 4th → 40 ms
  for (const age of [40, 10, 30, 20]) apply(age);
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.appliedCount, 4);
  assert.equal(snapshot.applyAgeAverageMs, 25);
  assert.equal(snapshot.applyAgeP95Ms, 40);
});

test("a superseded apply still contributes its own sample", () => {
  let now = 10_000;
  const tracker = createInputVisibleLatencyTracker({ enabled: true, now: () => now });
  tracker.recordApplied({ generation: 1, inputMask: 1, sentAtEpochMs: 9_000, baselineVisualHash: 1 });
  now = 10_100;
  tracker.recordApplied({ generation: 2, inputMask: 1, sentAtEpochMs: 9_500, baselineVisualHash: 1 });
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.supersededCount, 1, "the first pending apply was replaced");
  // both samples live in the distribution: superseding never retracts history
  assert.equal(snapshot.applyAgeLastMs, 600);
  assert.equal(snapshot.applyAgeP95Ms, 1000);
});

test("the visual baseline moves forward so re-presents stop counting as completion", () => {
  let now = 10_000;
  const tracker = createInputVisibleLatencyTracker({ enabled: true, now: () => now });
  tracker.recordApplied({ generation: 4, inputMask: 1, sentAtEpochMs: 9_000, baselineVisualHash: 0xaaaa });
  // a stale frame identical to the baseline must not complete the generation
  now = 10_020;
  assert.equal(tracker.recordObservation({ pollCount: 1, inputMask: 1, visualHash: 0xaaaa }), false);
  assert.equal(tracker.snapshot().visibleCount, 0);
  // but the baseline itself moves: after an explicit update the same hash is
  // the NEW baseline, and a matching frame stays non-completing too
  assert.equal(tracker.updatePendingVisualBaseline(0x2222), true);
  now = 10_040;
  assert.equal(
    tracker.recordObservation({ pollCount: 2, inputMask: 1, visualHash: 0x2222 }),
    false,
    "the updated baseline cannot complete its own generation"
  );
  assert.equal(tracker.hasPending(), true);
});

test("sample windows are bounded: only the newest samples matter at the p95", () => {
  const { tracker, apply } = makeTracker();
  for (let round = 0; round < 20; round += 1) apply(100 + round); // ages 100..119
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.appliedCount, 20);
  assert.equal(snapshot.applyAgeLastMs, 119);
  assert.equal(snapshot.applyAgeP95Ms, 118, "the 95th percentile of 20 samples is the 19th smallest");
});
