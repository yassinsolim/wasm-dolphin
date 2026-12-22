import assert from "node:assert/strict";
import test from "node:test";

import { AudioController } from "../src/audio.js";

function installBrowser({ search = "", state = "running", addModule = async () => {} } = {}) {
  const contexts = [];
  const listeners = new Map();
  class Context {
    constructor() {
      this.sampleRate = 48000;
      this.currentTime = 1;
      this.state = state;
      this.destination = {};
      this.audioWorklet = { addModule };
      this.starts = [];
      this.pendingResumes = [];
      contexts.push(this);
    }
    // Like a browser without a user gesture: resume() stays pending.
    resume() {
      return new Promise((resolve) => this.pendingResumes.push(resolve));
    }
    allowPlayback() {
      this.state = "running";
      for (const resolve of this.pendingResumes.splice(0)) resolve();
    }
    createGain() {
      return { gain: { value: 0, setTargetAtTime(value) { this.value = value; } }, connect() {} };
    }
    createBuffer(_channels, frames, sampleRate) {
      return { duration: frames / sampleRate, getChannelData: () => new Float32Array(frames) };
    }
    createBufferSource() {
      const starts = this.starts;
      return {
        connect() {},
        start(at) { starts.push({ at, duration: this.buffer.duration }); }
      };
    }
  }
  globalThis.window = {
    location: { search },
    AudioContext: Context,
    setInterval: () => 1,
    clearInterval() {},
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: (type) => listeners.delete(type)
  };
  globalThis.crossOriginIsolated = true;
  globalThis.AudioWorkletNode = class {
    connect() {}
    disconnect() {}
  };
  return { contexts, listeners };
}

function pcm(frames) {
  return { available: true, channels: 2, sampleRate: 48000, frames, samples: new Int16Array(frames * 2) };
}

const settled = (promise) => Promise.race([
  promise.then(() => true),
  new Promise((resolve) => setTimeout(() => resolve(false), 50))
]);

test("unmuting without a user gesture does not block, and plays after the next gesture", async () => {
  const { contexts, listeners } = installBrowser({ state: "suspended" });
  const audio = new AudioController();
  let mixes = 0;
  audio.setSource((frames) => { mixes += 1; return pcm(frames); });

  assert.equal(await settled(audio.setMuted(false)), true, "a mount awaits this call");
  assert.equal(audio.audible, false);
  assert.equal(mixes, 0, "nothing may be queued on a frozen clock");

  listeners.get("keydown")();
  contexts[0].allowPlayback();
  await new Promise((resolve) => setImmediate(resolve));
  await audio.pump();
  assert.ok(contexts[0].starts.length > 0);
  assert.equal(audio.audible, true);
  assert.equal(listeners.size, 0);
});

test("chunks queued late play back to back instead of leaving gaps", async () => {
  const { contexts } = installBrowser();
  const audio = new AudioController();
  const context = () => contexts[0];
  // Each chunk takes 15 ms to arrive, so it lands inside the start lead.
  audio.setSource((frames) => { context().currentTime += 0.015; return pcm(frames); });
  await audio.setMuted(false);
  for (let tick = 0; tick < 20; tick += 1) {
    context().currentTime = Math.max(context().currentTime, audio.nextPlayTime - 0.03);
    await audio.pump();
  }

  const { starts } = context();
  for (let i = 1; i < starts.length; i += 1) {
    const gap = starts[i].at - (starts[i - 1].at + starts[i - 1].duration);
    assert.ok(Math.abs(gap) < 1e-6, `chunk ${i} starts ${(gap * 1000).toFixed(1)} ms off`);
  }
  assert.equal(audio.profile.underrunCount, 0);
});

test("running dry counts as one underrun, however long it lasts", async () => {
  const { contexts } = installBrowser();
  const audio = new AudioController();
  let source = pcm;
  audio.setSource((frames) => source(frames));
  await audio.setMuted(false);
  source = () => ({ available: true, frames: 0, samples: new Int16Array(0) });
  for (let tick = 0; tick < 10; tick += 1) {
    contexts[0].currentTime += 1;
    await audio.pump();
  }
  assert.equal(audio.profile.underrunCount, 1);
});

test("the core hears about every mute change, including the ones from the dial", async () => {
  installBrowser();
  const audio = new AudioController();
  audio.setSource(pcm);
  const heard = [];
  audio.setMuteListener((muted) => heard.push(muted));

  await audio.setMuted(false);
  audio.setVolume(0.5);
  audio.setVolume(0);
  assert.equal(audio.audible, false);
  audio.setVolume(0.3);
  assert.deepEqual(heard, [false, true, false]);
});

test("a failing source is reported in the stats, not thrown at the caller", async () => {
  installBrowser();
  const audio = new AudioController();
  audio.setSource(() => { throw new Error("worker gone"); });
  assert.equal(await audio.setMuted(false), false);
  assert.equal(audio.stats, "worker gone");
  assert.equal(audio.audible, false);
});

test("worklet transport requested before the disc is mounted activates on a later unmute", async () => {
  installBrowser({ search: "?audiotransport=worklet" });
  const audio = new AudioController();
  audio.setSource(pcm);
  let loaded = false;
  audio.setTransportBridge(async () =>
    loaded ? { active: true } : { active: false, reason: "core-not-loaded" });

  await audio.setMuted(false);
  assert.equal(audio.activeTransport, "legacy");
  loaded = true;
  await audio.setMuted(false);
  assert.equal(audio.activeTransport, "worklet");
});

test("a mute during worklet start-up wins", async () => {
  let finishModule;
  installBrowser({
    search: "?audiotransport=worklet",
    addModule: () => new Promise((resolve) => { finishModule = resolve; })
  });
  const audio = new AudioController();
  const sent = [];
  audio.setTransportBridge(async (config) => { sent.push(config.muted); return { active: true }; });

  const unmute = audio.setMuted(false);
  await audio.setMuted(true);
  finishModule();
  await unmute;
  assert.equal(audio.activeTransport, "worklet");
  assert.equal(sent.at(-1), true, "the producer must end up muted");
});
