// The visual cadence: a tri-state flag that follows the video path when
// unset, an FNV-1a hash over the visible texels only (WebGPU row padding
// excluded), and a telemetry record whose allocation matches the ring
import assert from "node:assert/strict";
import test from "node:test";

import {
  WGPU_VISUAL_SAMPLE_WIDTH,
  WGPU_VISUAL_SAMPLE_HEIGHT,
  WGPU_VISUAL_BYTES_PER_ROW,
  WGPU_VISUAL_READBACK_BYTES,
  WGPU_VISUAL_READBACK_RING_SIZE,
  requestedWgpuVisualCadence,
  hashWgpuVisualSample,
  createWgpuVisualCadenceTelemetry,
} from "../src/wgpu-visual-cadence.js";

test("the flag is explicit: 1 on, 0 off, absent follows the video path", () => {
  assert.equal(requestedWgpuVisualCadence("?wgpuvisual=1"), true);
  assert.equal(requestedWgpuVisualCadence("?wgpuvisual=0"), false);
  assert.equal(requestedWgpuVisualCadence("?other=1"), false, "no video: off");
  assert.equal(
    requestedWgpuVisualCadence("?other=1", { hardwareVideo: true }),
    true,
    "the hardware path defaults the sampler on"
  );
  assert.equal(
    requestedWgpuVisualCadence("?video=wgpu&wgpuvisual=0"),
    false,
    "even the wgpu video path can be opted out"
  );
});

test("the layout constants align to the 256-byte copyTextureToBuffer rows", () => {
  assert.equal(WGPU_VISUAL_SAMPLE_WIDTH * 4, 384);
  assert.equal(WGPU_VISUAL_BYTES_PER_ROW, 512, "384 padded up to the next 256-byte multiple");
  assert.equal(
    WGPU_VISUAL_READBACK_BYTES,
    WGPU_VISUAL_BYTES_PER_ROW * WGPU_VISUAL_SAMPLE_HEIGHT
  );
});

test("the hash covers the visible texels and ignores the row padding", () => {
  const bytes = new Uint8Array(WGPU_VISUAL_BYTES_PER_ROW * WGPU_VISUAL_SAMPLE_HEIGHT);
  bytes.fill(0, 0, WGPU_VISUAL_BYTES_PER_ROW * 2);
  const base = hashWgpuVisualSample(bytes);
  assert.notEqual(base, 0);
  // junk in the padding must not change the hash
  for (let y = 0; y < WGPU_VISUAL_SAMPLE_HEIGHT; y += 1) {
    bytes[y * WGPU_VISUAL_BYTES_PER_ROW + WGPU_VISUAL_SAMPLE_WIDTH * 4] = 0xff;
  }
  assert.equal(hashWgpuVisualSample(bytes), base, "padding is not hashed");
  // junk in a visible texel must change it
  bytes[7] = 0x80;
  assert.notEqual(hashWgpuVisualSample(bytes), base);
});

test("degenerate geometries hash to zero rather than throwing", () => {
  assert.equal(hashWgpuVisualSample(new Uint8Array(8)), 0, "too small for one row");
  assert.equal(hashWgpuVisualSample(new Uint8Array(16), { height: 0 }), 0);
  assert.equal(hashWgpuVisualSample(new Uint8Array(16), { width: 0 }), 0);
  // a view into a bigger buffer works
  const big = new Uint8Array(WGPU_VISUAL_BYTES_PER_ROW * WGPU_VISUAL_SAMPLE_HEIGHT + 64);
  big.fill(7, 32);
  const sub = new Uint8Array(big.buffer, 32);
  assert.notEqual(hashWgpuVisualSample(sub), 0);
});

test("telemetry starts closed and allocates nothing, or opens with the ring", () => {
  const off = createWgpuVisualCadenceTelemetry(false);
  assert.equal(off.enabled, false);
  assert.equal(off.source, "none");
  assert.equal(off.allocatedReadbackBytes, 0);
  assert.equal(off.latestHash, 0);
  const on = createWgpuVisualCadenceTelemetry(true);
  assert.equal(on.enabled, true);
  assert.equal(on.source, "wgpu-downsample-readback");
  assert.equal(on.allocatedReadbackBytes, WGPU_VISUAL_READBACK_BYTES * WGPU_VISUAL_READBACK_RING_SIZE);
  assert.equal(on.schema, "wasm-dolphin.wgpu-visual-cadence.v1");
});
