// Copyright 2026 wasm-dolphin contributors
// SPDX-License-Identifier: GPL-2.0-or-later

import assert from "node:assert/strict";
import test from "node:test";

import { WGPU_LEGACY_COMMAND_OPCODE as OP, WGPU_RESOURCE_CLASS as RESOURCE, WGPU_SEMANTIC_EVENT_KIND as KIND } from "../src/wgpu-legacy-semantic-decoder.js";
import { WGPU_RESOURCE_EPOCH_KIND as EPOCH, createWgpuResourceGenerationTracker } from "../src/wgpu-resource-generation-tracker.js";
import { WGPU_UBO_RING_ROLE, createWgpuUboComputeReconstruction } from "../src/wgpu-ubo-compute-reconstruction.js";

test("a resource created and destroyed in one transaction leaves the live count unchanged", () => {
  const tracker = createWgpuResourceGenerationTracker();
  tracker.beginEpoch(1, { kind: EPOCH.CONSUMER_RESET });
  const decorate = (opcode, args) => tracker.decorate({
    kind: KIND.COMMAND, opcode, resourceClass: RESOURCE.BUFFER, resourceId: 5,
    args, payloadBytes: new Uint8Array(0)
  }, { staged: true });

  tracker.beginTransaction(1);
  decorate(OP.CREATE_BUFFER, []);
  decorate(OP.DESTROY, [1, 5]);
  tracker.commit(1);
  assert.equal(tracker.summary().liveResourceCount, 0);

  tracker.beginTransaction(2);
  decorate(OP.CREATE_BUFFER, []);
  tracker.commit(2);
  assert.equal(tracker.summary().liveResourceCount, 1);
});

// WebGPU rejects a pending mapAsync() when the buffer is destroyed.
function deviceWithPendingMaps() {
  const pass = { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} };
  return {
    limits: {
      maxBufferSize: 1 << 24, maxStorageBufferBindingSize: 1 << 24,
      maxStorageBuffersPerShaderStage: 8, maxComputeInvocationsPerWorkgroup: 256,
      maxComputeWorkgroupSizeX: 256, maxComputeWorkgroupsPerDimension: 65535, maxBindGroups: 4
    },
    createBuffer({ size }) {
      const storage = new ArrayBuffer(size);
      const pending = [];
      return {
        getMappedRange: () => storage,
        unmap() {},
        mapAsync: () => new Promise((_, reject) => pending.push(reject)),
        destroy() { for (const reject of pending) reject(new Error("buffer destroyed")); }
      };
    },
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      copyBufferToBuffer() {}, beginComputePass: () => pass, finish: () => ({})
    })
  };
}

test("a batch rejected before reset cannot invalidate the new generation", async () => {
  const manager = createWgpuUboComputeReconstruction({
    device: deviceWithPendingMaps(), slotSize: 8192, watchDeviceLoss: false
  });
  manager.registerResource({
    resourceId: 7, role: WGPU_UBO_RING_ROLE, buffer: {}, size: 64 * 1024, usage: 0x0080
  });
  const stage = () => manager.stage({
    resourceId: 7, resourceClass: "GS", destinationOffset: 0, bytes: new Uint8Array(64)
  });

  stage();
  const rejected = manager.reject(manager.seal());
  manager.reset("scene-change");

  assert.equal(await rejected, false);
  assert.equal(manager.snapshot().failed, false);
  stage();
});
