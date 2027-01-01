// Device loss: only the device that is actually active may trigger the
// shutdown path; the reason string comes from info.message, info.reason, or
// "unknown"; every teardown hook is called in order with the right arguments
import assert from "node:assert/strict";
import test from "node:test";

import { handleWgpuDeviceLoss } from "../src/wgpu-device-lifecycle.js";

test("a lost device that is not the active one changes nothing", () => {
  const calls = [];
  const r = handleWgpuDeviceLoss({
    activeDevice: {},
    lostDevice: {},
    recordError: (...t) => calls.push(["recordError", ...t]),
    markFatal: (...t) => calls.push(["markFatal", ...t]),
    cancelReplay: () => calls.push(["cancelReplay"]),
  });
  assert.equal(r.handled, false);
  assert.deepEqual(calls, [], "no teardown hook ran at all");
});

test("the reason falls back through message, reason and unknown", () => {
  const detailOf = (info) =>
    handleWgpuDeviceLoss({ activeDevice: {}, lostDevice: {}, info }).detail;
  assert.equal(detailOf({ message: "bob died" }), "bob died");
  assert.equal(detailOf({ reason: "out-of-memory" }), "out-of-memory");
  assert.equal(detailOf({}), "unknown");
  assert.equal(detailOf(null), "unknown");
  assert.equal(handleWgpuDeviceLoss({ lostDevice: {} }).detail, "unknown");
});

test("a real loss tears everything down in order", () => {
  const order = [];
  const active = { device: "a" };
  const r = handleWgpuDeviceLoss({
    activeDevice: active,
    lostDevice: active,
    info: { reason: "destroyed" },
    recordError: (k, d) => order.push(["recordError", k, d]),
    markFatal: (k, d) => order.push(["markFatal", k, d]),
    cancelReplay: () => order.push(["cancelReplay"]),
    clearReplayState: () => order.push(["clearReplayState"]),
    invalidateGeometry: () => order.push(["invalidateGeometry"]),
    clearActiveDevice: () => order.push(["clearActiveDevice"]),
    setBackend: (name) => order.push(["setBackend", name]),
    postStatus: (message) => order.push(["postStatus", message]),
  });
  assert.equal(r.handled, true);
  assert.equal(r.detail, "destroyed");
  assert.deepEqual(order.slice(0, 2), [
    ["recordError", "device-lost", "destroyed"],
    ["markFatal", "device-lost", "destroyed"],
  ]);
  assert.deepEqual(order.map((entry) => entry[0]), [
    "recordError",
    "markFatal",
    "cancelReplay",
    "clearReplayState",
    "invalidateGeometry",
    "clearActiveDevice",
    "setBackend",
    "postStatus",
  ]);
  assert.equal(order[5][0], "clearActiveDevice", "the backend flip comes after the clear");
  assert.equal(order[6][1], "webgpu-lost");
  assert.equal(order[7][1], "WebGPU device lost: destroyed");
});

test("without a lost device reference nothing is handled even with hooks", () => {
  assert.equal(handleWgpuDeviceLoss({ activeDevice: null, lostDevice: null }).handled, false);
});
