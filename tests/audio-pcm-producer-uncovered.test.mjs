// The producer telemetry fields nobody asserts yet: fallback reasons and the
// recordMix hook. These run the same fixture pattern as audio-pcm-producer.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  AUDIO_PCM_HEADER,
  createAudioPcmRing,
  consumeAudioPcm,
} from "../src/audio-pcm-ring.js";
import { AudioPcmProducer } from "../src/audio-pcm-producer.js";

function fixture(core) {
  const mixes = [];
  const producer = new AudioPcmProducer({
    api: () => core,
    setTimer: () => 1,
    clearTimer() {},
    recordMix: (requested, mixed, durationMs) => mixes.push({ requested, mixed, durationMs }),
  });
  return { producer, core, mixes };
}

test("a healthy install reports worklet as active with no fallback reason", () => {
  const heapU8 = new Uint8Array(32768);
  const heap16 = new Int16Array(heapU8.buffer);
  const core = {
    heapU8,
    audioSampleRate: () => 48000,
    audioChannels: () => 2,
    audioBufferFrames: () => 4096,
    audioBuffer: () => 1024,
    mixAudio: (frames) => (heap16.fill(1, 512, 512 + frames * 2), frames),
  };
  const { producer } = fixture(core);
  const result = producer.install(createAudioPcmRing().sab, { muted: true });
  assert.deepEqual(result, { active: true, reason: "" });
  const telemetry = producer.telemetry();
  assert.equal(telemetry.activeTransport, "worklet");
  assert.equal(telemetry.requestedTransport, "worklet");
  assert.equal(telemetry.transportFallbackReason, "");
  assert.ok(telemetry.workletRing, "an installed producer publishes a live ring");
});

test("a missing core mix surfaces the exact failure and stays on legacy", () => {
  const { producer, core } = fixture({ audioSampleRate: () => 48000 });
  const result = producer.install(createAudioPcmRing().sab);
  assert.equal(result.active, false);
  assert.equal(result.reason, "core-audio-unavailable");
  assert.equal(producer.telemetry().activeTransport, "legacy");
  assert.equal(producer.telemetry().transportFallbackReason, "core-audio-unavailable");
  assert.equal(core.audioBuffer, undefined);
});

test("each refill mix records requested and mixed frame counts with real durations", () => {
  const heapU8 = new Uint8Array(32768);
  const heap16 = new Int16Array(heapU8.buffer);
  const core = {
    heapU8,
    audioSampleRate: () => 48000,
    audioChannels: () => 2,
    audioBufferFrames: () => 4096,
    audioBuffer: () => 1024,
    mixAudio: (frames) => (heap16.fill(7, 512, 512 + frames * 2), frames - 10),
  };
  const { producer, mixes } = fixture(core);
  producer.install(createAudioPcmRing().sab, { muted: false });
  consumeAudioPcm(producer.ring, new Float32Array(128), new Float32Array(128));
  producer.refill(1); // one mix attempt per refill

  assert.equal(mixes.length, 1);
  const mix = mixes[0];
  assert.ok(mix.requested > 0);
  assert.equal(mix.mixed, mix.requested - 10, "the partial mix is what got recorded");
  assert.equal(mix.durationMs >= 0, true);
  assert.equal(producer.telemetry().workletRing.producerRefills, 1);
});

test("an empty mix counts toward the empty-mix counter and stops the refill loop", () => {
  const heapU8 = new Uint8Array(32768);
  const core = {
    heapU8,
    audioSampleRate: () => 48000,
    audioChannels: () => 2,
    audioBufferFrames: () => 4096,
    audioBuffer: () => 1024,
    mixAudio: () => 0,
  };
  const { producer } = fixture(core);
  const ring = createAudioPcmRing();
  producer.install(ring.sab, { muted: false });
  consumeAudioPcm(ring, new Float32Array(128), new Float32Array(128));
  // refill returns 0 because nothing was written, and the loop stops after one try
  assert.equal(producer.refill(4), 0);
  const ring2 = createAudioPcmRing();
  producer.install(ring2.sab, { muted: false });
  consumeAudioPcm(ring2, new Float32Array(128), new Float32Array(128));
  producer.refill(4);
  assert.ok(Atomics.load(ring2.header, AUDIO_PCM_HEADER.PRODUCER_EMPTY_MIXES) > 0);
});
