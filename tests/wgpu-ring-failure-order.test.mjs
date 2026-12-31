import assert from "node:assert/strict";
import test from "node:test";

import {
  WGPU_CONSUMER_ERROR_HEADER_INDEX,
  WGPU_CONSUMER_STATE_FAILED,
  WGPU_CONSUMER_STATE_HEADER_INDEX,
  enableWgpuNonDroppingBackpressure,
  failWgpuRingConsumer,
} from "../src/wgpu-ring-backpressure.js";

test("the error code is in place when the producer can first see FAILED", (t) => {
  const ring = { headerI32: new Int32Array(new SharedArrayBuffer(7 * 4)), protocolV3Enabled: false };
  assert.equal(enableWgpuNonDroppingBackpressure(ring), true);

  let errorAtFailure = null;
  const compareExchange = Atomics.compareExchange;
  t.mock.method(Atomics, "compareExchange", (array, index, expected, replacement) => {
    const previous = compareExchange(array, index, expected, replacement);
    if (index === WGPU_CONSUMER_STATE_HEADER_INDEX && replacement === WGPU_CONSUMER_STATE_FAILED) {
      errorAtFailure = Atomics.load(array, WGPU_CONSUMER_ERROR_HEADER_INDEX);
    }
    return previous;
  });

  assert.equal(failWgpuRingConsumer(ring, 7), true);
  assert.equal(errorAtFailure, 7);
});
