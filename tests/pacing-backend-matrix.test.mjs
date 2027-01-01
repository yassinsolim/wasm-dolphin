// The host picks a pacing mode from the video backend and the ?pacing= URL;
// the presentation-pacing module decides how a fresh frame reaches the
// canvas given that mode and the legacy rollback flag. These cover the
// backend-default matrix end to end through the real host and the pure
// delivery rule it feeds.
import assert from "node:assert/strict";
import test from "node:test";

import { EmulatorHost } from "../src/core-host.js";
import {
  FRESH_FRAME_DELIVERY,
  freshFrameDeliveryForPacing,
} from "../src/presentation-pacing.js";

function createCanvas() {
  return {
    width: 640,
    height: 480,
    getContext: () => ({
      createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      drawImage() {},
      putImageData() {}
    })
  };
}

function hostFor(search) {
  globalThis.window = { location: { search, href: "http://127.0.0.1:8080/" } };
  globalThis.document = { createElement: createCanvas };
  globalThis.localStorage = undefined;
  const host = new EmulatorHost({
    canvas: createCanvas(),
    onStatus: () => {}
  });
  delete globalThis.window;
  delete globalThis.document;
  return host;
}

test("tick is the software default and smooth the WebGPU-Real default", () => {
  assert.equal(hostFor("").presentationPacing, "tick");
  assert.equal(hostFor("?video=wgpu").presentationPacing, "smooth");
});

test("an explicit ?pacing wins over the backend default everywhere", () => {
  assert.equal(hostFor("?video=wgpu&pacing=direct").presentationPacing, "direct");
  assert.equal(hostFor("?pacing=smooth").presentationPacing, "smooth");
});

test("OGL keeps direct as its default because its GPU path feeds no re-paint cache", () => {
  assert.equal(hostFor("?video=ogl").presentationPacing, "direct");
  assert.equal(hostFor("?video=ogl&pacing=tick").presentationPacing, "tick");
});

test("the delivery rule behind the host's choice: smooth queues, tick queues under the legacy flag", () => {
  assert.equal(freshFrameDeliveryForPacing("tick", false), FRESH_FRAME_DELIVERY.IMMEDIATE);
  assert.equal(freshFrameDeliveryForPacing("direct", false), FRESH_FRAME_DELIVERY.IMMEDIATE);
  assert.equal(freshFrameDeliveryForPacing("smooth", false), FRESH_FRAME_DELIVERY.QUEUED);
  assert.equal(freshFrameDeliveryForPacing("tick", true), FRESH_FRAME_DELIVERY.QUEUED);
  assert.equal(freshFrameDeliveryForPacing(undefined, false), FRESH_FRAME_DELIVERY.IMMEDIATE);
});
