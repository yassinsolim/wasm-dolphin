// Copyright 2026 wasm-dolphin contributors
// SPDX-License-Identifier: GPL-2.0-or-later

import assert from "node:assert/strict";
import test from "node:test";

import {
  buildDenseUboSourcePacket,
  planDenseUboPacket,
} from "../src/wgpu-ubo-packet.js";

function backing(seed) {
  // Leading and trailing guard bytes catch views that ignore byteOffset.
  return Uint8Array.from({ length: 24 }, (_, index) => seed + index).buffer;
}

const VIEWS = {
  ArrayBuffer: (buffer) => buffer.slice(4, 20),
  DataView: (buffer) => new DataView(buffer, 4, 16),
  Uint32Array: (buffer) => new Uint32Array(buffer, 4, 4),
};

for (const [name, view] of Object.entries(VIEWS)) {
  test(`dense UBO packet copies the bytes of ${name} payloads`, () => {
    const buffers = [backing(0x10), backing(0x40), backing(0x90)];
    const expected = buffers.map((buffer) => new Uint8Array(buffer, 4, 16));
    const plan = (payloads) =>
      planDenseUboPacket({ ringSize: 4096, payloads, changeMask: 7 });

    const payloads = buffers.map(view);
    assert.deepEqual(plan(payloads), plan(expected));
    assert.deepEqual(
      buildDenseUboSourcePacket(plan(payloads), payloads),
      buildDenseUboSourcePacket(plan(expected), expected)
    );
  });
}
