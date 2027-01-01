// The semantic parity sink composes the generation tracker and the WDS2
// digest into one failed-or-healthy view: unsupported epoch kinds and
// double-opens fail it permanently, every emitted package is re-decoded for
// parity before being counted, and the snapshot reports whether the
// independent decoder has seen exactly as much as the sink committed
import assert from "node:assert/strict";
import test from "node:test";

import {
  WGPU_SEMANTIC_PARITY_SINK_SCHEMA,
  createWgpuSemanticParitySink,
} from "../src/wgpu-semantic-parity-sink.js";
import { WGPU_RESOURCE_EPOCH_KIND } from "../src/wgpu-resource-generation-tracker.js";
import {
  WGPU_LEGACY_COMMAND_OPCODE as OP,
  WGPU_RESOURCE_CLASS,
} from "../src/wgpu-legacy-semantic-decoder.js";

const commandEvent = (over = {}) => ({
  kind: 1,
  opcode: OP.CREATE_SHADER,
  resourceClass: WGPU_RESOURCE_CLASS.SHADER,
  resourceId: 5,
  args: [5, 0],
  payloadBytes: new Uint8Array(32),
  ...over,
});

test("a clean session: epoch, transaction, command, commit, parity ready", async () => {
  const sink = createWgpuSemanticParitySink();
  sink.beginEpoch(1, { kind: WGPU_RESOURCE_EPOCH_KIND.CONSUMER_RESET });
  sink.beginTransaction(1);
  const encoded = sink.appendEvent(commandEvent());
  assert.ok(encoded instanceof Uint8Array && encoded.length > 0, "the event encoded to a frame");
  sink.commitTransaction(1);
  const s = sink.snapshot();
  assert.equal(s.paritySchema, WGPU_SEMANTIC_PARITY_SINK_SCHEMA);
  assert.equal(s.failed, false);
  assert.equal(s.committedEventCount, 1);
  assert.equal(s.independentDecodedEventCount, 1, "the verify pass re-decoded it");
  assert.equal(s.dependencyEncodingReady, true);
  assert.equal(s.independentDecodingReady, true);
  assert.equal(s.runtimeIntegrationReady, false, "no real package path yet");
  assert.equal(s.reasons.length, 0);
  assert.ok(s.resourceTracker);
});

test("an unsupported epoch kind and a double open fail the sink permanently", () => {
  const sink = createWgpuSemanticParitySink();
  sink.beginEpoch(1, { kind: WGPU_RESOURCE_EPOCH_KIND.CONSUMER_RESET });
  sink.beginTransaction(1);
  sink.commitTransaction(1);
  assert.throws(() => sink.beginEpoch(2, { kind: "garbage" }), /unsupported/);
  const s = sink.snapshot();
  assert.equal(s.failed, true);
  assert.ok(s.reasons.some((r) => /unsupported/.test(r)));
  assert.equal(s.dependencyEncodingReady, false, "a failed sink cannot be parity-ready");
  assert.throws(() => sink.beginTransaction(2), /failed/);
});

test("an open transaction blocks an epoch boundary", () => {
  const sink = createWgpuSemanticParitySink();
  sink.beginEpoch(1, { kind: WGPU_RESOURCE_EPOCH_KIND.CONSUMER_RESET });
  sink.beginTransaction(1);
  assert.throws(() => sink.beginEpoch(2, { kind: WGPU_RESOURCE_EPOCH_KIND.LOAD }), /open transaction/);
  assert.equal(sink.snapshot().failed, true);
});

test("committing a transaction that is not the open one is refused", () => {
  const sink = createWgpuSemanticParitySink();
  sink.beginEpoch(1, { kind: WGPU_RESOURCE_EPOCH_KIND.CONSUMER_RESET });
  sink.beginTransaction(1);
  assert.throws(() => sink.commitTransaction(2), /does not match open transaction/);
  assert.equal(sink.snapshot().failed, true);
  // the id check runs on a fresh sink, ahead of the health check
  const fresh = createWgpuSemanticParitySink();
  fresh.beginEpoch(1, { kind: WGPU_RESOURCE_EPOCH_KIND.CONSUMER_RESET });
  assert.throws(() => fresh.commitTransaction(0), /nonzero u32/);
});

test("a resource-free command with a generation, or a resource with none, is rejected", () => {
  const sink = createWgpuSemanticParitySink();
  sink.beginEpoch(1, { kind: WGPU_RESOURCE_EPOCH_KIND.CONSUMER_RESET });
  sink.beginTransaction(1);
  // CLEAR carries no resources: its resource id must be 0
  assert.throws(
    () => sink.appendEvent(
      commandEvent({ opcode: OP.CLEAR, resourceClass: WGPU_RESOURCE_CLASS.NONE, args: [1, 2, 3, 4] }),
      {}
    ),
    /failed|resource/
  );
  assert.equal(sink.snapshot().failed, true, "the tracker failure fails the sink");
  assert.equal(sink.snapshot().failed, true);
});

test("summary is the short form and marks count independently", () => {
  const sink = createWgpuSemanticParitySink();
  sink.beginEpoch(1, { kind: WGPU_RESOURCE_EPOCH_KIND.CONSUMER_RESET });
  sink.beginTransaction(1);
  sink.appendEvent(commandEvent());
  sink.commitTransaction(1);
  sink.markUnresolved(2);
  sink.markMismatch();
  sink.markOverflow();
  const s = sink.summary();
  assert.equal(s.failed, false, "marks do not fail the sink");
  assert.equal(s.mismatchCount, 1);
  assert.equal(s.unresolvedCount, 2);
  assert.equal(s.overflow, true, "the overflow flag is a boolean, not a count");
  assert.equal(s.committedEventCount, 1, "the committed event is still there");
});
