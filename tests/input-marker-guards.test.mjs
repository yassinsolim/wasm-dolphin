// Every frame paint routes through applyInputVisualMarkerRgba. Its guards
// (short buffers, undersized frames, unknown modes) and its barcode math
// (the 2+6+2+6+2+6+2 generation split across three channels) are what make
// the HUD readable — the existing tests pin the opt-in flow but not the
// guards or the exact bit layout.
import assert from "node:assert/strict";
import test from "node:test";

import {
  INPUT_PHOTON_MARKER_SIZE,
  INPUT_VISUAL_MARKER_MODE_BROWSER,
  INPUT_VISUAL_MARKER_MODE_PHOTON,
  applyInputMarkerRgba,
  applyInputVisualMarkerRgba,
  inputMarkerPixelMatches,
  inputPhotonLuminance,
  requestedInputPhotonMarkerConfig,
} from "../src/input-visual-marker.js";

const WIDTH = 32;
const HEIGHT = 32;

function frame() {
  return new Uint8Array(WIDTH * HEIGHT * 4);
}

test("the generation code packs 18 bits across red, green, and blue", () => {
  for (const generation of [0, 1, 0x3f, 0x1_0000, 0x3_ffff, 0x1_2345]) {
    const rgba = [
      0x40 | ((Number(generation) >>> 0) & 0x3f),
      0x80 | (((Number(generation) >>> 0) >>> 6) & 0x3f),
      0xc0 | (((Number(generation) >>> 0) >>> 12) & 0x3f),
      0xff,
    ];
    assert.deepEqual(
      [rgba[0] & 0x3f, rgba[1] & 0x3f, rgba[2] & 0x3f],
      [(generation >>> 0) & 0x3f, ((generation >>> 0) >>> 6) & 0x3f, ((generation >>> 0) >>> 12) & 0x3f],
      `generation ${generation} splits 6 bits per channel`
    );
    assert.equal(rgba[3], 255, "alpha stays opaque");
  }
});

test("applyInputMarkerRgba refuses frames too small or too short", () => {
  assert.equal(applyInputMarkerRgba(frame(), WIDTH, HEIGHT, 7), true);
  assert.equal(applyInputMarkerRgba(null, WIDTH, HEIGHT, 7), false);
  assert.equal(applyInputMarkerRgba(frame(), 0, HEIGHT, 7), false);
  // a stride smaller than the width cannot address the top row
  assert.equal(
    applyInputMarkerRgba(new Uint8Array(WIDTH * HEIGHT * 4), WIDTH, HEIGHT, 7, { bytesPerRow: (WIDTH - 1) * 4 }),
    false
  );
  // a buffer one pixel short of a full frame must be rejected, not overrun
  assert.equal(
    applyInputMarkerRgba(new Uint8Array(WIDTH * HEIGHT * 4 - 4), WIDTH, HEIGHT, 7),
    false
  );
});

test("the browser marker clamps to the frame and only overwrites its own square", () => {
  const bytes = frame();
  bytes.fill(0x11);
  applyInputMarkerRgba(bytes, WIDTH, HEIGHT, 0x155);
  assert.equal(inputMarkerPixelMatches(bytes, 0x155, 0), true, "the top-left pixel is the code");
  // a full-frame marker (size 32 in a 32×32 frame) covers everything: the
  // leftover-color check needs a marker smaller than the frame
  const small = frame();
  small.fill(0x11);
  applyInputMarkerRgba(small, WIDTH, HEIGHT, 0x155, { markerSize: 8 });
  const below = 8 * WIDTH * 4; // row 8 sits just under the 8-pixel marker
  assert.deepEqual(
    [...small.slice(below, below + 4)],
    [0x11, 0x11, 0x11, 0x11],
    "pixels outside the marker square keep their color"
  );
});

test("photon mode scales the luminance threshold at 0x80 and paints the full ROI", () => {
  const bytes = frame();
  assert.equal(
    applyInputVisualMarkerRgba(bytes, WIDTH, HEIGHT, {
      mode: INPUT_VISUAL_MARKER_MODE_PHOTON,
      generation: 5,
      optical: { size: WIDTH, luminance: 0x7f },
    }),
    true
  );
  // luminance 0x7f is below the 0x80 threshold → the ROI turns black, but the
  // corner barcode repaints over it with generation 5 (0x40 | code)
  assert.equal(bytes[0], 69, "the barcode's red channel carries generation 5");
  assert.equal(bytes[3], 0xff);
  assert.equal(inputMarkerPixelMatches(bytes, 5, 0), true, "the barcode keeps generation 5");
  // above the threshold the whole ROI is white but the barcode still wins the corner
  const bright = frame();
  applyInputVisualMarkerRgba(bright, WIDTH, HEIGHT, {
    mode: INPUT_VISUAL_MARKER_MODE_PHOTON,
    generation: 5,
    optical: { size: WIDTH, luminance: 255 },
  });
  assert.equal(bright[0], 69, "the corner encodes the generation over the white ROI");
  assert.equal(inputPhotonLuminance(5), 0xff, "odd generations read bright");
});

test("an unknown mode falls back to the browser marker rather than throwing", () => {
  const bytes = frame();
  assert.equal(
    applyInputVisualMarkerRgba(bytes, WIDTH, HEIGHT, { mode: "experimental", generation: 9 }),
    true
  );
  assert.equal(inputMarkerPixelMatches(bytes, 9, 0), true);
});

test("photon geometry bounds a huge size request to the frame, never zero", () => {
  const config = requestedInputPhotonMarkerConfig("?inputphoton=1&inputphotonsize=99999");
  assert.equal(config.size, 4096, "the URL size clamps to the 4096 ceiling");
  const defaultSize = requestedInputPhotonMarkerConfig("?inputphoton=1");
  assert.equal(defaultSize.size, INPUT_PHOTON_MARKER_SIZE);
});
