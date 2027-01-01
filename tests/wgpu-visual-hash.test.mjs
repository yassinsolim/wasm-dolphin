// hashWgpuVisualSample's FNV-1a over visible texels and the cadence
// telemetry's counters. Padding exclusion is covered in
// wgpu-visual-cadence.test.mjs; these pin the hash's degenerate inputs, the
// final dimension-mixing steps, and the tristate cadence request.
import assert from "node:assert/strict";
import test from "node:test";

import {
  createWgpuVisualCadenceTelemetry,
  hashWgpuVisualSample,
  requestedWgpuVisualCadence,
} from "../src/wgpu-visual-cadence.js";

test("the hash rejects degenerate inputs instead of hashing garbage", () => {
  const bytes = new Uint8Array(64);
  assert.equal(hashWgpuVisualSample(bytes, { width: 0, height: 2 }), 0, "no width, no hash");
  assert.equal(hashWgpuVisualSample(bytes, { width: 4, height: 0 }), 0, "no rows, no hash");
  assert.equal(
    hashWgpuVisualSample(bytes.subarray(0, 8), { width: 4, height: 2 }),
    0,
    "a buffer short of stride*rows is rejected, not partially read"
  );
  assert.notEqual(
    hashWgpuVisualSample(bytes, { width: 4, height: 2, bytesPerRow: 16 }),
    0,
    "a well-formed tiny buffer hashes fine"
  );
});

test("empty or absent sources hash deterministically to the dimension seed", () => {
  const width = 4;
  const height = 2;
  const bytesPerRow = 16;
  const expected = (() => {
    let hash = 2166136261;
    for (let offset = 0; offset < height * bytesPerRow; offset += 1) {
      hash ^= 0;
      hash = Math.imul(hash, 16777619);
    }
    hash ^= width * 4;
    hash = Math.imul(hash, 16777619);
    hash ^= height;
    return hash >>> 0;
  })();
  // a real zeroed buffer hashes to the pure dimension seed
  assert.equal(hashWgpuVisualSample(new Uint8Array(height * bytesPerRow), { width, height, bytesPerRow }), expected);
  // but a null source becomes an empty view and is rejected outright
  assert.equal(hashWgpuVisualSample(null, { width, height, bytesPerRow }), 0);
});

test("changing one visible byte flips the hash", () => {
  const bytes = new Uint8Array(32);
  bytes.fill(7);
  const before = hashWgpuVisualSample(bytes, { width: 4, height: 2, bytesPerRow: 16 });
  bytes[10] = 8;
  assert.notEqual(hashWgpuVisualSample(bytes, { width: 4, height: 2, bytesPerRow: 16 }), before);
});

test("telemetry starts at zero and the cadence request is a strict tristate", () => {
  const telemetry = createWgpuVisualCadenceTelemetry(true);
  assert.equal(telemetry.enabled, true);
  assert.equal(telemetry.source, "wgpu-downsample-readback");
  assert.equal(telemetry.encodedSampleCount, 0);
  assert.equal(telemetry.busyDropCount, 0);
  assert.equal(createWgpuVisualCadenceTelemetry(false).source, "none");

  assert.equal(requestedWgpuVisualCadence(""), false, "unset follows the video path (off for software)");
  assert.equal(requestedWgpuVisualCadence("?wgpuvisual=1"), true, "explicit on");
  assert.equal(requestedWgpuVisualCadence("?wgpuvisual=0"), false, "explicit off");
  assert.equal(requestedWgpuVisualCadence("?wgpuvisual=nonsense"), false, "junk is not hardware");
  assert.equal(
    requestedWgpuVisualCadence("", { hardwareVideo: true }),
    true,
    "the hardware path defaults the sampler on (issue #7)"
  );
});
