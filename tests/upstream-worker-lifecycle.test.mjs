import assert from "node:assert/strict";
import test from "node:test";

import { UpstreamWorkerAdapter } from "../src/upstream-worker-adapter.js";

class FakeWorker {
  static created = [];
  constructor() {
    this.listeners = {};
    this.posted = [];
    this.terminated = false;
    FakeWorker.created.push(this);
  }
  addEventListener(type, listener) { this.listeners[type] = listener; }
  postMessage(message) { this.posted.push(message); }
  terminate() { this.terminated = true; }
  reply(fields = {}) {
    this.listeners.message({ data: { id: this.posted.at(-1).id, ok: true, ...fields } });
  }
}

function setup(options = {}) {
  FakeWorker.created = [];
  globalThis.window = { location: { href: "http://127.0.0.1:8080/" } };
  globalThis.Worker = FakeWorker;
  const statuses = [];
  const adapter = new UpstreamWorkerAdapter({
    ...options,
    onStatus: (message, tone) => statuses.push({ message, tone })
  });
  return { adapter, statuses };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function loadAdapter(options) {
  const context = setup(options);
  const loading = context.adapter.load();
  await tick();
  const [worker] = FakeWorker.created;
  worker.reply();
  await loading;
  return { ...context, worker };
}

const pauses = (worker) => worker.posted
  .filter((message) => message.type === "validationSetCorePaused")
  .map((message) => message.payload.paused);

test("pause stops the core and start resumes it", async () => {
  const { adapter, statuses, worker } = await loadAdapter();
  adapter.pause();
  worker.reply({ paused: true });
  adapter.start();
  worker.reply({ paused: false });
  await tick();

  assert.deepEqual(pauses(worker), [true, false]);
  assert.deepEqual(statuses, []);
});

test("start after a mount leaves the booting core alone", async () => {
  const { adapter, worker } = await loadAdapter();
  const before = worker.posted.length;
  adapter.start();
  assert.equal(worker.posted.length, before);
});

test("a core that cannot pause reports it", async () => {
  const { adapter, statuses, worker } = await loadAdapter();
  adapter.pause();
  worker.reply({ paused: false, error: "SetCorePaused export unavailable" });
  await tick();
  assert.deepEqual(statuses, [{ message: "SetCorePaused export unavailable", tone: "error" }]);
});

test("concurrent loads share one worker and one load request", async () => {
  const { adapter } = setup();
  const loads = Promise.all([adapter.load(), adapter.load()]);
  await tick();
  const [worker] = FakeWorker.created;
  assert.equal(FakeWorker.created.length, 1);
  assert.equal(worker.posted.filter((message) => message.type === "load").length, 1);
  worker.reply();
  await loads;
});

test("a worker script that fails to load is reported and a retry starts a new worker", async () => {
  const { adapter, statuses } = setup();
  const first = adapter.load();
  await tick();
  FakeWorker.created[0].listeners.error({ message: undefined });
  await assert.rejects(first, /failed to load/);
  assert.equal(statuses[0].tone, "error");
  assert.equal(FakeWorker.created[0].terminated, true);

  const second = adapter.load();
  await tick();
  assert.equal(FakeWorker.created.length, 2);
  FakeWorker.created[1].reply();
  await second;
  assert.equal(adapter.loaded, true);
});

test("a retry says to reload once the canvas went to the failed worker", async () => {
  const { adapter } = setup();
  adapter.transferCanvasFn = () => ({});
  const first = adapter.load();
  await tick();
  assert.ok(FakeWorker.created[0].posted[0].payload.canvas);
  FakeWorker.created[0].listeners.error({ message: undefined });
  await assert.rejects(first);
  await assert.rejects(adapter.load(), /Reload the page/);
});

test("a disc mounted over a running game boots once that game has stopped", async () => {
  const { adapter, worker } = await loadAdapter();
  const mounts = () => worker.posted.filter((message) => message.type === "mountFile").length;
  const mounting = adapter.mountGame({ name: "disc.iso", size: 1 });
  await tick();
  worker.reply({ coreBoot: { attempted: true, accepted: false }, coreStateName: "Stopping" });
  for (let waited = 0; mounts() < 2 && waited < 2000; waited += 20) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(mounts(), 2);
  worker.reply({ coreBoot: { attempted: true, accepted: true }, coreStateName: "Starting" });
  assert.equal((await mounting).coreBoot.accepted, true);
});

test("input held while the core loads is delivered once it is up", async () => {
  const { adapter } = setup();
  const loading = adapter.load();
  await tick();
  adapter.setInputState({ mask: 1 });
  adapter.setInputState({ mask: 4 });
  const [worker] = FakeWorker.created;
  worker.reply();
  await loading;
  const inputs = worker.posted.filter((message) => message.type.startsWith("setInput"));
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].payload.mask, 4);
});

test("a request that cannot be posted rejects and leaves nothing pending", async () => {
  const { adapter } = setup();
  adapter.worker = { postMessage() { throw new Error("could not be cloned"); } };
  await assert.rejects(adapter.request("mountFile", { file: () => {} }), /could not be cloned/);
  assert.equal(adapter.pending.size, 0);
});
