// The upload watermark: the consumer publishes how far it has drained the
// upload arena by the bytes it frees, wrapped by the arena size. The staged
// window rebase keeps scan cursors inside the new suffix. Reject the mess:
// zero sizes, out-of-range pointers, overruns past the arena
import assert from "node:assert/strict";
import test from "node:test";

import {
  WGPU_UPLOAD_READ_HEADER_INDEX,
  rebaseWgpuStagedUploadWindow,
  nextWgpuUploadRead,
  publishWgpuUploadRead,
  enableWgpuUploadWatermark,
} from "../src/wgpu-upload-watermark.js";

test("a rebase keeps the cursor inside the new suffix or rewinds it", () => {
  assert.deepEqual(
    rebaseWgpuStagedUploadWindow({
      startIndex: 100,
      writeIndex: 110,
      scanCursor: 104,
      stagedUploadIndices: [101, 107],
    }),
    { ok: true, startIndex: 100, scanCursor: 104 }
  );
  // a cursor beyond the suffix falls back to the new start
  assert.deepEqual(
    rebaseWgpuStagedUploadWindow({
      startIndex: 100,
      writeIndex: 110,
      scanCursor: 200,
    }),
    { ok: true, startIndex: 100, scanCursor: 100 }
  );
  assert.deepEqual(
    rebaseWgpuStagedUploadWindow({ startIndex: 100, writeIndex: 110 }),
    { ok: true, startIndex: 100, scanCursor: 100 },
    "no cursor given: start at the new suffix"
  );
});

test("staged uploads outside the new suffix refuse the rebase", () => {
  assert.deepEqual(
    rebaseWgpuStagedUploadWindow({
      startIndex: 100,
      writeIndex: 110,
      stagedUploadIndices: [99],
    }).ok,
    false,
    "before the suffix start"
  );
  assert.deepEqual(
    rebaseWgpuStagedUploadWindow({
      startIndex: 100,
      writeIndex: 110,
      stagedUploadIndices: [110],
    }).ok,
    false,
    "110 is the write index: nothing staged there yet"
  );
  assert.equal(
    rebaseWgpuStagedUploadWindow({
      startIndex: 100,
      writeIndex: 110,
      stagedUploadIndices: [109],
    }).ok,
    true,
    "the last byte inside the suffix is fine"
  );
});

test("the next read is where the freed bytes end, wrapped by the arena", () => {
  // base 0x1000, arena 0x100: pointer just past the arena start
  assert.equal(
    nextWgpuUploadRead({
      currentRead: 0,
      uploadPointer: 0x1040,
      uploadBytes: 0x20,
      uploadArenaBase: 0x1000,
      uploadArenaSize: 0x100,
    }),
    0x60,
    "40 bytes in, 32 freed: read moves to 0x60"
  );
  // a wrap: the read is near the end of the arena
  assert.equal(
    nextWgpuUploadRead({
      currentRead: 8,
      uploadPointer: 0x10f0,
      uploadBytes: 0x10,
      uploadArenaBase: 0x1000,
      uploadArenaSize: 0x100,
    }),
    0x100,
    "pointer 0xf0 in, read 8: 0xf0-0x8+0x10 lands one byte into the next cycle"
  );
});

test("uploads that are not inside the arena are refused", () => {
  const args = (over = {}) => ({
    currentRead: 0,
    uploadPointer: 0x1040,
    uploadBytes: 0x20,
    uploadArenaBase: 0x1000,
    uploadArenaSize: 0x100,
    ...over,
  });
  assert.equal(nextWgpuUploadRead(args({ uploadArenaSize: 0 })), null);
  assert.equal(nextWgpuUploadRead(args({ uploadBytes: 0 })), null);
  assert.equal(nextWgpuUploadRead(args({ uploadBytes: 0x101 })), null, "bigger than the arena");
  assert.equal(nextWgpuUploadRead(args({ uploadPointer: 0xf00 })), null, "below the base");
  assert.equal(nextWgpuUploadRead(args({ uploadPointer: 0x1200 })), null, "past the end");
  assert.equal(
    nextWgpuUploadRead(args({ uploadPointer: 0x10e1, uploadBytes: 0x20 })),
    null,
    "the bytes would run past the arena"
  );
});

test("publishing needs the watermark protocol on, and stores the read", () => {
  const ring = (words) => {
    const shared = new SharedArrayBuffer(words * 4);
    return {
      headerI32: new Int32Array(shared),
      uploadBase: 0x1000,
      uploadSize: 0x100,
    };
  };
  const off = ring(8);
  assert.equal(publishWgpuUploadRead(off, 0x1040, 0x20), null, "not enabled");
  const r = ring(8);
  assert.equal(enableWgpuUploadWatermark(r), true);
  assert.equal(r.uploadWatermarkEnabled, true);
  assert.equal(publishWgpuUploadRead(r, 0x1040, 0x20), 0x60);
  assert.equal(
    Atomics.load(r.headerI32, WGPU_UPLOAD_READ_HEADER_INDEX),
    0x60,
    "the consumer saw the read move"
  );
  // too short a header cannot be enabled
  const tiny = ring(2);
  assert.equal(enableWgpuUploadWatermark(tiny), false);
  assert.equal(enableWgpuUploadWatermark(null), false);
});
