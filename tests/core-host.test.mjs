import assert from "node:assert/strict";
import test from "node:test";

import { EmulatorHost } from "../src/core-host.js";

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

function setup(storage) {
  globalThis.window = { location: { search: "", href: "http://127.0.0.1:8080/" } };
  globalThis.document = { createElement: createCanvas };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, ...storage });
  const statuses = [];
  const host = new EmulatorHost({
    canvas: createCanvas(),
    onStatus: (message, tone) => statuses.push({ message, tone })
  });
  return { host, statuses };
}

test("a demo save slot that cannot be written or read is an error, not a success", () => {
  const { host, statuses } = setup({
    get() { throw new DOMException("Access is denied", "SecurityError"); }
  });
  host.saveState();
  host.loadState();
  assert.deepEqual(statuses.map(({ tone }) => tone), ["error", "error"]);
});

test("a damaged demo save slot is reported and keeps the running demo", () => {
  const { host, statuses } = setup({ value: { getItem: () => "{\"frame\":" } });
  host.frame = 42;
  host.loadState();
  assert.equal(statuses.at(-1).tone, "error");
  assert.equal(host.frame, 42);
});

test("a disc that fails to mount is reported as an error", async () => {
  const { host, statuses } = setup({ value: {} });
  host.adapterAvailable = async () => true;
  host.adapter.load = async () => { throw new Error("no worker"); };
  await host.mountFile(new File(["disc"], "disc.iso"));
  assert.equal(statuses.at(-1).tone, "error");
  assert.match(statuses.at(-1).message, /no worker/);
});

test("reset does not paint the demo over a running game", () => {
  const { host } = setup({ value: {} });
  let demoPixels = 0;
  host.demo = { pixel: () => { demoPixels += 1; return 0; } };
  host.drawFocusMarker = () => {};
  host.mode = "dolphin";
  host.reset();
  assert.equal(demoPixels, 0);
});
