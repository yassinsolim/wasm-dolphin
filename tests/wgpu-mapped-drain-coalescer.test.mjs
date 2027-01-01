// The mapped-upload drain: boundaries may coalesce (defer) once per deadline,
// caps and open passes force a flush, a stale generation answers nothing,
// only the armed timer itself may fire, and bad metrics flush rather than
// guess. Real waits are faked with immediate timers — this is decision logic,
// not scheduling
import assert from "node:assert/strict";
import test from "node:test";

import {
  WGPU_MAPPED_DRAIN_MAX_AGE_MS,
  WGPU_MAPPED_DRAIN_FORCE_REASONS,
  createWgpuMappedDrainCoalescer,
} from "../src/wgpu-mapped-drain-coalescer.js";

test("limits are defaulted, frozen and positive", () => {
  const c = createWgpuMappedDrainCoalescer();
  assert.equal(c.snapshot().config.maxAgeMs, WGPU_MAPPED_DRAIN_MAX_AGE_MS);
  assert.throws(
    () => createWgpuMappedDrainCoalescer({ maxAgeMs: 0 }),
    RangeError
  );
  assert.throws(
    () => createWgpuMappedDrainCoalescer({ maxBytes: -1 }),
    RangeError
  );
  assert.throws(
    () => createWgpuMappedDrainCoalescer({ maxRecords: Infinity }),
    RangeError
  );
});

test("an idle boundary does nothing, a pending one defers once", () => {
  const c = createWgpuMappedDrainCoalescer({ enabled: true, maxAgeMs: 4 });
  let r = c.atBoundary();
  assert.equal(r.action, "none");
  assert.equal(r.reason, "no-pending");
  r = c.atBoundary({ pending: true, pendingAgeMs: 0 });
  assert.equal(r.action, "defer", "first boundary with pending work coalesces");
  assert.equal(r.reason, "first-boundary");
  assert.equal(r.timerToken.sequence, 1);
  assert.equal(r.delayMs, 4, "armed for the full deadline");
  // a timer that is not the armed one is stale
  assert.equal(c.onTimer({ sequence: 99, generation: 0 }).reason, "stale-timer");
  // the armed one fires and flushes
  r = c.onTimer(r.timerToken, { pending: true, pendingAgeMs: 4 });
  assert.equal(r.action, "flush");
  assert.equal(r.reason, "timer-deadline");
  // firing again is stale: no timer is armed anymore
  assert.equal(c.onTimer(r.timerToken, { pending: true }).reason, "stale-timer");
});

test("caps and encoders flush immediately even when coalescing is on", () => {
  const c = createWgpuMappedDrainCoalescer({ enabled: true, maxAgeMs: 4 });
  assert.equal(c.atBoundary({ pending: true, pendingAgeMs: 4 }).reason, "age-cap");
  assert.equal(c.atBoundary({ pending: true, pendingBytes: 1 << 20 }).reason, "byte-cap");
  assert.equal(c.atBoundary({ pending: true, pendingRecords: 640 }).reason, "record-cap");
  assert.equal(c.atBoundary({ pending: true, hasOpenPass: true }).reason, "pass");
  assert.equal(c.atBoundary({ pending: true, hasRenderEncoder: true }).reason, "render");
});

test("a second boundary before the timer flushes, and the timer is cancelled", () => {
  const c = createWgpuMappedDrainCoalescer({ enabled: true, maxAgeMs: 10 });
  const first = c.atBoundary({ pending: true, pendingAgeMs: 1 });
  assert.equal(first.action, "defer");
  const second = c.atBoundary({ pending: true, pendingAgeMs: 3 });
  assert.equal(second.action, "flush");
  assert.equal(second.reason, "second-boundary");
  assert.equal(second.cancelledTimerToken.sequence, 1, "the armed timer went with it");
  // the stale token is refused after the cancel
  assert.equal(c.onTimer(first.timerToken).reason, "stale-timer");
});

test("a generation mismatch answers none and counts, a reset bumps it", () => {
  const c = createWgpuMappedDrainCoalescer({ enabled: true });
  c.reset({ generation: 7 });
  assert.equal(
    c.atBoundary({ pending: true, generation: 6 }).reason,
    "stale-generation"
  );
  assert.equal(c.snapshot().telemetry.generationMismatches, 1);
  assert.equal(c.atBoundary({ pending: true, generation: 7 }).action, "defer");
  // a force from the old generation is also refused
  assert.equal(
    c.force("present", { pending: true, generation: 6 }).reason,
    "stale-generation"
  );
});

test("every documented force reason is accepted, junk reasons throw", () => {
  const c = createWgpuMappedDrainCoalescer({ enabled: true });
  for (const reason of Object.values(WGPU_MAPPED_DRAIN_FORCE_REASONS)) {
    assert.equal(c.force(reason, { pending: true }).action, "flush", reason);
    assert.equal(c.snapshot().telemetry.flushReasons[reason], 1);
  }
  assert.throws(() => c.force("because"), RangeError);
});

test("bad pending metrics flush rather than defer on a guess", () => {
  const c = createWgpuMappedDrainCoalescer({ enabled: true });
  assert.equal(
    c.atBoundary({ pending: true, pendingBytes: -1 }).reason,
    "invalid-pending-metrics"
  );
  assert.equal(
    c.atBoundary({ pending: true, pendingAgeMs: NaN }).reason,
    "invalid-pending-metrics"
  );
  // a force tolerates junk metrics: it flushes regardless
  assert.equal(c.force("readback", { pending: true, pendingBytes: -1 }).action, "flush");
});

test("deadline overruns are charged to the telemetry, actual submissions included", () => {
  const c = createWgpuMappedDrainCoalescer({ enabled: true, maxAgeMs: 4 });
  c.atBoundary({ pending: true, pendingAgeMs: 10 });
  c.recordSubmission(9);
  c.recordSubmission(2);
  const t = c.snapshot().telemetry;
  // only the boundary seen the overrun (6 ms); the actual submission channels
  // it into their own max counters, not the decision overrun totals
  assert.equal(t.deadlineOverrunTotalMs, 6);
  assert.equal(t.deadlineOverrunMaxMs, 6);
  assert.equal(t.actualSubmissionAgeMaxMs, 9);
  assert.equal(t.actualDeadlineOverrunMaxMs, 5, "9 ms over a 4 ms deadline");
});
