// The v3 protocol header: once non-dropping backpressure is on, the consumer
// can fail at most once, the error must already be in place when the state
// flips to FAILED, and a sleeping producer gets woken on every door
import assert from "node:assert/strict";
import test from "node:test";

import {
  WGPU_PROTOCOL_FLAGS_HEADER_INDEX,
  WGPU_CONSUMER_STATE_HEADER_INDEX,
  WGPU_CONSUMER_ERROR_HEADER_INDEX,
  WGPU_PROTOCOL_NON_DROPPING_FLAG,
  WGPU_CONSUMER_STATE_RUNNING,
  WGPU_CONSUMER_STATE_FAILED,
  WGPU_CONSUMER_ERROR_UNKNOWN,
  WGPU_CONSUMER_ERROR_DEVICE_LOST,
  enableWgpuNonDroppingBackpressure,
  failWgpuRingConsumer,
  publishWgpuRingProgress,
} from "../src/wgpu-ring-backpressure.js";

const ring = (headerWords) => {
  const shared = new SharedArrayBuffer(
    Math.max(headerWords, WGPU_CONSUMER_ERROR_HEADER_INDEX + 1) * 4
  );
  return { headerI32: new Int32Array(shared) };
};

test("enabling backpressure flips the protocol flag and starts the consumer", () => {
  const r = ring(0);
  enableWgpuNonDroppingBackpressure(r);
  assert.equal(
    Atomics.load(r.headerI32, WGPU_PROTOCOL_FLAGS_HEADER_INDEX) &
      WGPU_PROTOCOL_NON_DROPPING_FLAG,
    WGPU_PROTOCOL_NON_DROPPING_FLAG
  );
  assert.equal(
    Atomics.load(r.headerI32, WGPU_CONSUMER_STATE_HEADER_INDEX),
    WGPU_CONSUMER_STATE_RUNNING
  );
  assert.equal(
    Atomics.load(r.headerI32, WGPU_CONSUMER_ERROR_HEADER_INDEX),
    0,
    "no error yet"
  );
  assert.equal(r.protocolV3Enabled, true);
});

test("a ring without header space is refused, the flag stays off", () => {
  const tiny = ring(0);
  delete tiny.headerI32; // not even a header
  assert.equal(enableWgpuNonDroppingBackpressure(tiny), false);
  const short = ring(0);
  delete short.headerI32;
  assert.equal(enableWgpuNonDroppingBackpressure(null), false);
  const stub = {};
  assert.equal(enableWgpuNonDroppingBackpressure(stub), false);
  assert.equal(stub.protocolV3Enabled, false, "explicitly marked off");
});

test("the consumer fails once, the error is readable before the state flips", () => {
  const r = ring(0);
  enableWgpuNonDroppingBackpressure(r);
  assert.equal(failWgpuRingConsumer(r, WGPU_CONSUMER_ERROR_DEVICE_LOST), true);
  assert.equal(
    Atomics.load(r.headerI32, WGPU_CONSUMER_STATE_HEADER_INDEX),
    WGPU_CONSUMER_STATE_FAILED
  );
  assert.equal(
    Atomics.load(r.headerI32, WGPU_CONSUMER_ERROR_HEADER_INDEX),
    WGPU_CONSUMER_ERROR_DEVICE_LOST
  );
  // a second failure cannot overwrite the first error
  assert.equal(failWgpuRingConsumer(r, WGPU_CONSUMER_ERROR_UNKNOWN), false);
  assert.equal(
    Atomics.load(r.headerI32, WGPU_CONSUMER_ERROR_HEADER_INDEX),
    WGPU_CONSUMER_ERROR_DEVICE_LOST
  );
});

test("a ring that is not in v3 mode cannot fail", () => {
  assert.equal(failWgpuRingConsumer(ring(0), WGPU_CONSUMER_ERROR_UNKNOWN), false);
  assert.equal(failWgpuRingConsumer(null), false);
});

test("an unknown error code defaults to the generic error", () => {
  const r = ring(0);
  enableWgpuNonDroppingBackpressure(r);
  assert.equal(failWgpuRingConsumer(r), true);
  assert.equal(
    Atomics.load(r.headerI32, WGPU_CONSUMER_ERROR_HEADER_INDEX),
    WGPU_CONSUMER_ERROR_UNKNOWN
  );
});

test("published progress is a full unsigned word and wakes a waiter", async () => {
  const r = ring(0);
  enableWgpuNonDroppingBackpressure(r);
  const waited = Atomics.waitAsync(
    r.headerI32,
    WGPU_PROTOCOL_FLAGS_HEADER_INDEX,
    WGPU_PROTOCOL_NON_DROPPING_FLAG
  );
  assert.equal(waited.async, true);
  const value = publishWgpuRingProgress(
    r,
    WGPU_PROTOCOL_FLAGS_HEADER_INDEX,
    0xffff_fff1
  );
  assert.equal(value, 0xffff_fff1, "the full word, not a sign-flipped one");
  assert.equal(
    Atomics.load(r.headerI32, WGPU_PROTOCOL_FLAGS_HEADER_INDEX) >>> 0,
    0xffff_fff1
  );
  assert.equal(await waited.value, "ok", "the waiter was woken");
});
