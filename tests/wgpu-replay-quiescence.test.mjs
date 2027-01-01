// The quiescence gate: a snapshot is only empty when every pending channel
// is drained; the stability tracker needs the ring empty at the same write
// index for two observations and a minimum duration before a replay may
// start; the GPU completion waits for onSubmittedWorkDone but never past
// the deadline; and a snapshot that changed under the GPU's feet throws
import assert from "node:assert/strict";
import test from "node:test";

import {
  isWgpuReplaySnapshotEmpty,
  requireWgpuReplayRing,
  createWgpuReplayStabilityTracker,
  awaitWgpuQueueCompletion,
  validatePostCompletionReplaySnapshot,
} from "../src/wgpu-replay-quiescence.js";

const emptySnapshot = {
  backlog: 0,
  readIndex: 0,
  publishedReadIndex: 0,
  stagedUploads: 0,
  heldReplay: null,
  pendingMappedUploads: 0,
  activeMappedBatches: 0,
  pendingRemaps: 0,
  capacityBlocked: false,
  mappedDrainTimerPending: false,
  loadFenceActive: false,
  fatal: false,
};

const snapshot = (over = {}) => ({ ...emptySnapshot, ...over });

test("only a fully drained snapshot counts as empty", () => {
  assert.equal(isWgpuReplaySnapshotEmpty(snapshot()), true);
  assert.equal(isWgpuReplaySnapshotEmpty(snapshot({ backlog: 1 })), false);
  assert.equal(isWgpuReplaySnapshotEmpty(snapshot({ readIndex: 1 })), false);
  assert.equal(
    isWgpuReplaySnapshotEmpty(snapshot({ publishedReadIndex: 5 })),
    false
  );
  assert.equal(isWgpuReplaySnapshotEmpty(snapshot({ stagedUploads: 2 })), false);
  assert.equal(isWgpuReplaySnapshotEmpty(snapshot({ heldReplay: {} })), false);
  assert.equal(
    isWgpuReplaySnapshotEmpty(snapshot({ pendingMappedUploads: 1 })),
    false
  );
  assert.equal(
    isWgpuReplaySnapshotEmpty(snapshot({ activeMappedBatches: 1 })),
    false
  );
  assert.equal(isWgpuReplaySnapshotEmpty(snapshot({ pendingRemaps: 3 })), false);
  assert.equal(
    isWgpuReplaySnapshotEmpty(snapshot({ capacityBlocked: true })),
    false
  );
  assert.equal(
    isWgpuReplaySnapshotEmpty(snapshot({ mappedDrainTimerPending: true })),
    false
  );
  assert.equal(
    isWgpuReplaySnapshotEmpty(snapshot({ loadFenceActive: true })),
    false
  );
  assert.equal(isWgpuReplaySnapshotEmpty(snapshot({ fatal: true })), false);
});

test("a replay without a registered command ring is refused, but only when required", () => {
  assert.doesNotThrow(() => requireWgpuReplayRing(null, false));
  assert.throws(() => requireWgpuReplayRing(null, true), TypeError);
  assert.throws(
    () => requireWgpuReplayRing({ registered: false }, true),
    /requires a registered command ring/
  );
  assert.doesNotThrow(() => requireWgpuReplayRing({ registered: true }, true));
});

test("the stability tracker needs repeated empty observations at one write index", () => {
  const tracker = createWgpuReplayStabilityTracker({
    minimumObservations: 2,
    minimumStableMs: 50,
  });
  // a busy ring resets the run
  assert.deepEqual(tracker.observe(snapshot({ backlog: 1 }), 0).ready, false);
  // first empty sight: not stable yet
  let r = tracker.observe(snapshot({ writeIndex: 0 }), 10);
  assert.equal(r.ready, false);
  assert.equal(r.stableEmptyObservations, 1);
  assert.equal(r.stableWriteIndex, 0);
  // same write index again, but only 40 ms in: still short
  r = tracker.observe(snapshot({ writeIndex: 0 }), 50);
  assert.equal(r.ready, false, "40 ms under the 50 ms minimum");
  assert.equal(r.stableEmptyMs, 40);
  // past 50 ms and a second observation: ready
  r = tracker.observe(snapshot({ writeIndex: 0 }), 61);
  assert.equal(r.ready, true);
  assert.equal(r.stableEmptyMs, 51);
});

test("a write index move during stability restarts the run", () => {
  const tracker = createWgpuReplayStabilityTracker({
    minimumObservations: 2,
    minimumStableMs: 0,
  });
  tracker.observe(snapshot(), 0);
  tracker.observe(snapshot(), 10);
  // a command landed: the ring moved, the count restarts
  let r = tracker.observe(snapshot({ writeIndex: 1, backlog: 1 }), 20);
  assert.equal(r.ready, false);
  r = tracker.observe(snapshot({ writeIndex: 1 }), 30);
  assert.equal(r.stableEmptyObservations, 1, "only one empty sight at the new index");
  r = tracker.observe(snapshot({ writeIndex: 1 }), 40);
  assert.equal(r.ready, true, "stable again after the second observation");
});

test("GPU completion times out at the deadline and reports its elapsed time", async () => {
  // no support: not completed, not required
  let r = await awaitWgpuQueueCompletion({}, { required: false, deadlineAtMs: 100 });
  assert.equal(r.completed, false);
  await assert.rejects(
    awaitWgpuQueueCompletion({}, { required: true, deadlineAtMs: 100 }),
    /requires GPU completion support/
  );
  // a queue that never answers loses the race to a deadline that fires
  let tick = 0;
  r = await awaitWgpuQueueCompletion(
    { onSubmittedWorkDone: () => new Promise(() => {}) },
    {
      deadlineAtMs: 90,
      now: () => tick * 10,
      setTimeoutFn: (fn) => {
        tick = 9;
        fn();
        return 1;
      },
      clearTimeoutFn: () => {},
    }
  ).catch((error) => ({ error: error.message }));
  assert.equal(r.error, "WGPU replay GPU completion timed out");
  // the deadline in the past is refused up front
  await assert.rejects(
    awaitWgpuQueueCompletion(
      { onSubmittedWorkDone: () => Promise.resolve() },
      { deadlineAtMs: 0, now: () => 5 }
    ),
    /timed out/
  );
});

test("a snapshot that changed during GPU completion is an error", () => {
  assert.throws(
    () =>
      validatePostCompletionReplaySnapshot(
        snapshot({ backlog: 2, readIndex: 1, publishedReadIndex: 1 }),
        0
      ),
    /changed during GPU completion/
  );
  assert.throws(
    () => validatePostCompletionReplaySnapshot(snapshot(), 7),
    /changed during GPU completion/
  );
  assert.doesNotThrow(() =>
    validatePostCompletionReplaySnapshot(snapshot({ writeIndex: 7 }), 7)
  );
});
