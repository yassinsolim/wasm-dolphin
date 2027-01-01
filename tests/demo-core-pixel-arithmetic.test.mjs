// The demo core is a hand-assembled WASM module. Its one exported function
// pixel(x, y, frame, buttons) returns a word stored directly into a
// little-endian Uint32Array over ImageData (ABGR layout):
//
//   alpha = 255
//   blue  = ((x ^ y) + (buttons * 17)) & 255
//   green = (y + (frame >>> 1)) & 255
//   red   = (x + frame) & 255
//
// so every channel depends on its inputs, wraps mod 256, and the button mask
// is visible only in blue (scaled by its 0x11 bit pattern). The existing test
// pins top-byte 255 and determinism; this file pins the exact arithmetic so a
// bytecode regression (a wrong shift, a missing mask) fails loudly.
import assert from "node:assert/strict";
import test from "node:test";

import { createDemoCoreWasmBytes, instantiateDemoCore } from "../src/wasm/demo-core.js";

// ABGR word → named channels, matching ImageData's little-endian layout.
function channels(word) {
  const v = word >>> 0;
  return {
    a: (v >>> 24) & 255,
    b: (v >>> 16) & 255,
    g: (v >>> 8) & 255,
    r: v & 255,
  };
}

function expected(x, y, frame, buttons) {
  return {
    a: 255,
    b: ((x ^ y) + (buttons * 17)) & 255,
    g: (y + (frame >>> 1)) & 255,
    r: (x + frame) & 255,
  };
}

test("pixel matches the assembled arithmetic at known inputs", async () => {
  const { instance } = await instantiateDemoCore();
  const pixel = instance.exports.pixel;
  for (const [x, y, frame, buttons] of [
    [12, 34, 56, 0],
    [255, 0, 0, 0],
    [0, 255, 0, 0],
    [0, 0, 255, 0],
    [200, 100, 200, 0],
  ]) {
    assert.deepEqual(channels(pixel(x, y, frame, buttons)), expected(x, y, frame, buttons), `${x},${y},${frame},${buttons}`);
  }
});

test("the button mask lands in blue and only there", async () => {
  const { instance } = await instantiateDemoCore();
  const pixel = instance.exports.pixel;
  const at = (buttons) => channels(pixel(12, 34, 56, buttons));
  assert.equal(at(0).b, (12 ^ 34) & 255, "buttons=0 leaves the plain xor value");
  assert.equal(at(1).b, ((12 ^ 34) + 17) & 255, "buttons=1 adds its 0x11 bit pattern");
  assert.equal(at(3).b, ((12 ^ 34) + 3 * 17) & 255, "the button byte contributes buttons * 0x11");
  assert.deepEqual(
    [at(1).r, at(1).g, at(1).a],
    [at(0).r, at(0).g, at(0).a],
    "red, green, and alpha are button-blind"
  );
});

test("alpha stays 255 across the full input range", async () => {
  const { instance } = await instantiateDemoCore();
  const pixel = instance.exports.pixel;
  for (const [x, y, frame, buttons] of [[0, 0, 0, 0], [255, 255, 255, 255], [128, 64, 32, 16]]) {
    assert.equal(channels(pixel(x, y, frame, buttons)).a, 255);
  }
});

test("channels wrap at 256 rather than saturate", async () => {
  const { instance } = await instantiateDemoCore();
  const pixel = instance.exports.pixel;
  // red = x + frame: 255 + 1 must wrap to 0, not clamp to 255
  assert.equal(channels(pixel(255, 0, 1, 0)).r, 0);
  // green = y + frame/2: 200 + 127 wraps to 71
  assert.equal(channels(pixel(0, 200, 255, 0)).g, (200 + 127) & 255);
});

test("the exported bytes still validate as WebAssembly", () => {
  assert.equal(WebAssembly.validate(createDemoCoreWasmBytes()), true);
});
