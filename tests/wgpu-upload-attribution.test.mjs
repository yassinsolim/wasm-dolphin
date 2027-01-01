// Upload attribution: every upload lands in a role and a size bucket, the
// pass windows close on END/abort/incomplete, queue-write outliers are kept
// but only the slowest, and mapped-stage timing is sampled on a stride
import assert from "node:assert/strict";
import test from "node:test";

import {
  WGPU_UPLOAD_ROLE,
  WGPU_UPLOAD_ROLE_NAMES,
  WGPU_UPLOAD_SIZE_BUCKET_LABELS,
  createWgpuUploadAttribution,
} from "../src/wgpu-upload-attribution.js";

test("uploads land in their role and size bucket, junk roles go to unknown", () => {
  const a = createWgpuUploadAttribution();
  a.recordUpload(WGPU_UPLOAD_ROLE.VERTEX, 64, 0);
  a.recordUpload(WGPU_UPLOAD_ROLE.VERTEX, 65, 64);
  a.recordUpload(WGPU_UPLOAD_ROLE.INDEX, 1 << 20, 0);
  a.recordUpload(99, 1, 0);
  const s = a.snapshot();
  assert.equal(s.totalCalls, 4);
  assert.equal(s.totalBytes, 64 + 65 + (1 << 20) + 1);
  assert.equal(s.callsByRole[WGPU_UPLOAD_ROLE.VERTEX], 2);
  assert.equal(s.bytesByRole[WGPU_UPLOAD_ROLE.VERTEX], 129);
  assert.equal(s.maxBytesByRole[WGPU_UPLOAD_ROLE.INDEX], 1 << 20);
  assert.equal(s.callsByRole[WGPU_UPLOAD_ROLE.UNKNOWN], 1, "role 99 is not a role");
  assert.equal(s.bucketCallsByRole[WGPU_UPLOAD_ROLE.VERTEX][0], 1, "64 is <=64");
  assert.equal(s.bucketCallsByRole[WGPU_UPLOAD_ROLE.VERTEX][1], 1, "65 is <=256");
  assert.equal(
    s.bucketCallsByRole[WGPU_UPLOAD_ROLE.INDEX][6],
    1,
    "1 MiB is past the last bound"
  );
  assert.equal(s.bucketCallsByRole[WGPU_UPLOAD_ROLE.VERTEX].length, WGPU_UPLOAD_SIZE_BUCKET_LABELS.length);
});

test("pass windows open on BEGIN and close on END, maxima survive", () => {
  const a = createWgpuUploadAttribution();
  a.recordUpload(WGPU_UPLOAD_ROLE.UBO, 512, 0);
  a.recordPassBegin();
  a.recordUpload(WGPU_UPLOAD_ROLE.UBO, 256, 0);
  a.recordPassEnd();
  a.recordPassBegin();
  a.recordUpload(WGPU_UPLOAD_ROLE.UBO, 1024, 0);
  a.recordPassEnd();
  a.recordPassEnd(); // not open: counted as incomplete, the window is dropped
  const s = a.snapshot();
  assert.equal(s.passAssociation.completedPassCount, 2);
  assert.equal(s.passAssociation.maxBytes, 1024, "the larger pass holds the max, not the sum");
  assert.equal(s.passAssociation.incompletePassCount, 1, "the trailing END is the pre-begin fold");
});

test("an END without a BEGIN and a BEGIN over a BEGIN both count as incomplete", () => {
  const a = createWgpuUploadAttribution();
  a.recordPassEnd();
  a.recordPassBegin();
  a.recordPassBegin();
  const s = a.snapshot();
  assert.equal(s.passAssociation.incompletePassCount, 2);
  assert.equal(s.passAssociation.completedPassCount, 0);
  assert.equal(s.passAssociation.abortedPassCount, 0);
});

test("destination spans measure min-to-max-end per role in the window", () => {
  const a = createWgpuUploadAttribution();
  a.recordPassBegin();
  a.recordUpload(WGPU_UPLOAD_ROLE.GEOMETRY, 100, 200);
  a.recordUpload(WGPU_UPLOAD_ROLE.GEOMETRY, 50, 0);
  a.recordUpload(WGPU_UPLOAD_ROLE.GEOMETRY, 10, 400);
  a.recordPassEnd();
  const s = a.snapshot();
  assert.equal(s.passAssociation.maxDestinationSpanBytesByRole[WGPU_UPLOAD_ROLE.GEOMETRY], 410, "0..410");
  assert.equal(s.passAssociation.maxDestinationSpanBytes, 410);
});

test("queue writes keep only the slowest outliers, the first 32 excepted", () => {
  const a = createWgpuUploadAttribution();
  for (let i = 0; i < 40; i += 1) {
    a.recordQueueWrite(WGPU_UPLOAD_ROLE.VERTEX, 1 << 20, 1000 - i, {
      passDepth: i,
      staged: true,
    });
  }
  const s = a.snapshot();
  assert.equal(s.queueWrite.slowEventObservedCount, 40, "all 40 crossed the slow bar");
  assert.equal(s.queueWrite.slowEvents.length, 32, "the cap holds");
  assert.equal(
    Math.min(...s.queueWrite.slowEvents.map((e) => e.durationMs)),
    969,
    "the weakest of the kept events is still in the top 32"
  );
  assert.equal(s.queueWrite.maxMs, 1000);
  assert.equal(s.queueWrite.slowEvents[0].staged, true);
});

test("capacity waits are one episode at a time, cancelled waits are not completed", () => {
  const a = createWgpuUploadAttribution();
  a.beginCapacityWait(WGPU_UPLOAD_ROLE.UBO);
  assert.equal(a.beginCapacityWait(WGPU_UPLOAD_ROLE.VERTEX), WGPU_UPLOAD_ROLE.UBO, "the second role is ignored while waiting");
  a.recordCapacityWaitDuration(WGPU_UPLOAD_ROLE.VERTEX, 12);
  const s = a.snapshot();
  assert.equal(s.capacityWait.totalEpisodes, 1);
  assert.equal(s.capacityWait.completedEpisodes, 1, "the duration closed the episode");
  assert.equal(s.capacityWait.completedByRole[WGPU_UPLOAD_ROLE.UBO], 1, "the episode belongs to the role that opened it, not the one reporting");
  assert.equal(s.capacityWait.totalMs, 12);
  assert.equal(s.capacityWait.active, false);
  // a cancelled wait adds nothing to the completed count
  a.beginCapacityWait(WGPU_UPLOAD_ROLE.INDEX);
  assert.equal(a.cancelCapacityWait(), true);
  assert.equal(a.snapshot().capacityWait.completedEpisodes, 1);
});

test("mapped-stage timing samples every 64th call, everything at exact timing", () => {
  let tick = 0;
  // only stride 64 exists: everything else is exact
  const a = createWgpuUploadAttribution({
    mappedStageTimingStride: 64,
    now: () => 10 * ++tick,
  });
  const one = a.beginMappedStageTiming(WGPU_UPLOAD_ROLE.UBO);
  assert.notEqual(one, null, "the first call is always sampled");
  a.finishMappedStageTiming(WGPU_UPLOAD_ROLE.UBO, one, 128);
  let sawNull = false;
  for (let i = 0; i < 63; i += 1) {
    const at = a.beginMappedStageTiming(WGPU_UPLOAD_ROLE.UBO);
    sawNull = sawNull || at === null;
  }
  assert.equal(sawNull, true, "unsampled calls return null");
  const s = a.snapshot();
  assert.equal(s.mappedStageTiming.mode, "per-role-periodic-sample");
  assert.equal(s.mappedStageTiming.sampleCount, 1, "only the first call was sampled");
  assert.equal(s.mappedStageTiming.eligibleCalls, 64);
  // a different role samples on its own sequence
  const other = a.beginMappedStageTiming(WGPU_UPLOAD_ROLE.VERTEX);
  assert.notEqual(other, null, "the vertex role starts its own stride");
});
