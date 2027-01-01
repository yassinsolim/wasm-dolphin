// The ownership trace: the JS side attaches to a native ring in the wasm
// heap (schema-validated, span-checked), drains new records into histograms
// and recent-record copies, counts ordering violations and epoch changes,
// and stops early at a chosen event
import assert from "node:assert/strict";
import test from "node:test";

import {
  WGPU_OWNERSHIP_TRACE_SCHEMA,
  WGPU_OWNERSHIP_TRACE_HEADER_WORDS,
  WGPU_OWNERSHIP_TRACE_RECORD_WORDS,
  WGPU_OWNERSHIP_EVENT,
  WGPU_COMMAND_PUBLICATION,
  requestedWgpuOwnershipTrace,
  attachWgpuOwnershipTraceFromApi,
  createWgpuOwnershipTrace,
} from "../src/wgpu-ownership-trace.js";

// A native-side ring written straight into a SharedArrayBuffer
function ring(capacity, records) {
  const heap = new SharedArrayBuffer(
    (WGPU_OWNERSHIP_TRACE_HEADER_WORDS + capacity * WGPU_OWNERSHIP_TRACE_RECORD_WORDS) * 4
  );
  const header = new Int32Array(heap, 0, WGPU_OWNERSHIP_TRACE_HEADER_WORDS);
  const slots = new Uint32Array(
    heap, WGPU_OWNERSHIP_TRACE_HEADER_WORDS * 4, capacity * WGPU_OWNERSHIP_TRACE_RECORD_WORDS
  );
  for (const [i, record] of records.entries()) {
    slots.set(record, i * WGPU_OWNERSHIP_TRACE_RECORD_WORDS);
  }
  Atomics.store(header, 0, records.length); // write
  Atomics.store(header, 1, 0);              // read
  Atomics.store(header, 2, capacity);
  Atomics.store(header, 3, 0);              // native dropped
  Atomics.store(header, 4, 0);              // epoch
  return { heap, header, descriptor: { ptr: 0, capacity } };
}

// a create-buffer command attributed to CPU slot 1, published immediately
const commandRecord = () => [
  WGPU_OWNERSHIP_EVENT.COMMAND, 0, 7, 42, 6, 9, 128,
  1 | (WGPU_COMMAND_PUBLICATION.IMMEDIATE << 8),
];

test("the request flag parses ?wgpuownershiptrace", () => {
  assert.equal(requestedWgpuOwnershipTrace("?wgpuownershiptrace=1"), true);
  assert.equal(requestedWgpuOwnershipTrace("?wgpuownershiptrace=0"), false);
  assert.equal(requestedWgpuOwnershipTrace("?other=1"), false);
});

test("attach refuses a wrong schema, a misaligned pointer, a short heap", () => {
  const trace = createWgpuOwnershipTrace();
  assert.throws(
    () => trace.attach({ ptr: 0, capacity: 2, schema: "other", headerWords: 5, recordWords: 8 }, new SharedArrayBuffer(256)),
    TypeError
  );
  void WGPU_OWNERSHIP_TRACE_HEADER_WORDS;
  assert.throws(
    () => trace.attach(
      { ptr: 1, capacity: 2, schema: WGPU_OWNERSHIP_TRACE_SCHEMA, headerWords: 5, recordWords: 8 },
      new SharedArrayBuffer(256)
    ),
    RangeError
  );
  assert.throws(
    () => trace.attach(
      { ptr: 0, capacity: 1, schema: WGPU_OWNERSHIP_TRACE_SCHEMA, headerWords: 5, recordWords: 8 },
      new SharedArrayBuffer((5 + 8) * 4 - 4)
    ),
    RangeError,
    "one word short of header+one record"
  );
  assert.equal(trace.snapshot().malformedDescriptorCount, 3, "all three refusals counted");
});

test("attach cross-checks the native header capacity before going live", () => {
  const trace = createWgpuOwnershipTrace();
  const heap = new SharedArrayBuffer(13 * 4);
  // header[2] is 0: the descriptor says 1
  assert.throws(
    () => trace.attach(
      { ptr: 0, capacity: 1, schema: WGPU_OWNERSHIP_TRACE_SCHEMA, headerWords: 5, recordWords: 8 },
      heap
    ),
    RangeError
  );
});

test("drain reads the ring once: histograms, attribution, upload bytes", () => {
  const r = ring(8, [
    commandRecord(),
    [WGPU_OWNERSHIP_EVENT.COMMAND, 0, 7, 43, 6, 9, 128, 1 | (2 << 8)],
    [WGPU_OWNERSHIP_EVENT.COMMAND, 0, 7, 44, 8, 9, 4096, 1],
    [WGPU_OWNERSHIP_EVENT.COMMAND, 0, 7, 45, 99, 9, 0, 1], // unknown opcode -> overflow
  ]);
  const trace = createWgpuOwnershipTrace({ recentRecordLimit: 4 });
  trace.attach(
    { ...r.descriptor, schema: WGPU_OWNERSHIP_TRACE_SCHEMA, headerWords: 5, recordWords: 8 },
    r.heap
  );
  const drained = trace.drain({ collect: true });
  assert.equal(drained.length, 4);
  assert.equal(drained[0].opcode, 6);
  assert.equal(drained[0].payloadLength, 128);
  assert.equal(drained[1].transactionId, 7);
  const state = trace.snapshot();
  assert.equal(state.observedRecords, 4);
  assert.equal(state.eventHistogram[WGPU_OWNERSHIP_EVENT.COMMAND], 4);
  assert.equal(state.opcodeHistogram[6], 2, "two CREATE_BUFFER commands");
  assert.equal(state.opcodeHistogram[8], 1, "one UPLOAD_TEXTURE");
  assert.equal(state.opcodeOverflowCount, 1, "opcode 99 is past the table");
  // upload bytes are billed to the command's attribution, both for op 6 and 8
  assert.equal(state.uploadBytesByAttribution[1], 128 + 128 + 4096);
  assert.equal(state.uploadBytesByAttribution[0] + state.uploadBytesByAttribution[2], 0);
  assert.equal(state.zeroTransactionCommandCount, 0);
  assert.equal(state.maximumTransactionId, 7);
});

test("a stopped drain parks the read pointer mid-batch and resumes", () => {
  const r = ring(8, [
    commandRecord(),
    [WGPU_OWNERSHIP_EVENT.COMMAND, 0, 7, 44, 6, 9, 4, 1],
    commandRecord(),
  ]);
  const trace = createWgpuOwnershipTrace();
  trace.attach(
    { ...r.descriptor, schema: WGPU_OWNERSHIP_TRACE_SCHEMA, headerWords: 5, recordWords: 8 },
    r.heap
  );
  // drain until the first COMMAND is seen (immediately)
  assert.equal(trace.drain({ stopAfterEvent: WGPU_OWNERSHIP_EVENT.COMMAND }), 1);
  // resume: two more records without the stop
  assert.equal(trace.drain(), 2);
  assert.equal(trace.drain(), 0, "empty: nothing new");
  assert.equal(trace.snapshot().drainedBatches, 2);
});

test("a header that changed under the reader fails that batch", () => {
  const r = ring(2, [commandRecord(), commandRecord()]);
  const trace = createWgpuOwnershipTrace();
  trace.attach(
    { ...r.descriptor, schema: WGPU_OWNERSHIP_TRACE_SCHEMA, headerWords: 5, recordWords: 8 },
    r.heap
  );
  Atomics.store(r.header, 2, 3); // the native side rebuilt the ring wider
  assert.deepEqual(trace.drain({ collect: true }), []);
  const state = trace.snapshot();
  assert.equal(state.registered, false, "the bad header detaches the trace");
  assert.equal(state.malformedHeaderCount, 1, "the batch is counted, not lost");
});

test("an unattached drain is a no-op", () => {
  const trace = createWgpuOwnershipTrace();
  assert.equal(trace.drain(), 0);
  assert.deepEqual(trace.drain({ collect: true }), []);
});
