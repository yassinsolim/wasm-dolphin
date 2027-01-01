// The shared-audio ring is the only thing connecting the core's mixer to the
// AudioWorklet. Its malformed-input paths (open, validate) and its telemetry
// snapshot are load-bearing but uncovered: the base tests only exercise the
// happy write/consume path.
import assert from "node:assert/strict";
import test from "node:test";

import {
  AUDIO_PCM_HEADER,
  AUDIO_PCM_STATE_MUTED,
  AUDIO_PCM_STATE_RUNNING,
  audioPcmFreeFrames,
  createAudioPcmRing,
  openAudioPcmRing,
  snapshotAudioPcmRing,
  validateAudioPcmRing,
} from "../src/audio-pcm-ring.js";

test("open rejects plain ArrayBuffers and odd sample-area sizes", () => {
  assert.throws(() => openAudioPcmRing(new ArrayBuffer(1024)), /SharedArrayBuffer/);
  // 256-byte header + 3 bytes of samples is not a whole Int16 stereo frame
  assert.throws(() => openAudioPcmRing(new SharedArrayBuffer(256 + 3)), /complete stereo/);
  // and so is an SAB that is nothing but header
  assert.throws(() => openAudioPcmRing(new SharedArrayBuffer(100)), /SharedArrayBuffer/);
  const ok = openAudioPcmRing(new SharedArrayBuffer(256 + 4));
  assert.equal(ok.samples.length, 2, "one stereo frame of Int16 samples");
});

test("validate enforces the exact capacity, channel count, and sample rate", () => {
  // validate hard-codes the default 8192-frame capacity: a small test ring
  // can never pass it, which is exactly the production contract (workers
  // refuse a mismatched SAB).
  const ring = createAudioPcmRing();
  assert.equal(validateAudioPcmRing(ring), ring, "a default ring validates to itself");
  Atomics.store(ring.header, AUDIO_PCM_HEADER.CHANNELS, 1);
  assert.throws(() => validateAudioPcmRing(ring), /stereo Int16 at 48 kHz/);
  Atomics.store(ring.header, AUDIO_PCM_HEADER.CHANNELS, 2);
  Atomics.store(ring.header, AUDIO_PCM_HEADER.SAMPLE_RATE, 44100);
  assert.throws(() => validateAudioPcmRing(ring), /stereo Int16 at 48 kHz/);
  Atomics.store(ring.header, AUDIO_PCM_HEADER.SAMPLE_RATE, 48000);
  Atomics.store(ring.header, AUDIO_PCM_HEADER.CAPACITY_FRAMES, 7);
  assert.throws(() => validateAudioPcmRing(ring), /capacity/);
  // a non-default-capacity ring never validates, at any header values
  assert.throws(() => validateAudioPcmRing(createAudioPcmRing(8)), /capacity/);
});

test("free frames clamp at zero when the read index lags a full wrap", () => {
  const ring = createAudioPcmRing(4);
  // available = write - read = 5 unsigned → clamped against capacity 4 → free 0
  Atomics.store(ring.header, AUDIO_PCM_HEADER.WRITE_INDEX, 5);
  Atomics.store(ring.header, AUDIO_PCM_HEADER.READ_INDEX, 0);
  assert.equal(audioPcmFreeFrames(ring.header), 0);
  Atomics.store(ring.header, AUDIO_PCM_HEADER.WRITE_INDEX, 6);
  assert.equal(audioPcmFreeFrames(ring.header), 0, "still full: writes cannot un-free space");
});

test("snapshot converts every header word, microseconds included", () => {
  const ring = createAudioPcmRing(4);
  Atomics.store(ring.header, AUDIO_PCM_HEADER.STATE, AUDIO_PCM_STATE_RUNNING);
  Atomics.store(ring.header, AUDIO_PCM_HEADER.UNDERRUN_FRAMES, 12);
  Atomics.store(ring.header, AUDIO_PCM_HEADER.PRODUCER_TIMER_GAP_MAX_US, 2500);
  const snap = snapshotAudioPcmRing(ring);
  assert.equal(snap.state, AUDIO_PCM_STATE_RUNNING);
  assert.equal(snap.underrunFrames, 12);
  assert.equal(snap.producerTimerGapMaxMs, 2.5, "the telemetry reports gap time in milliseconds");
  assert.equal(snap.epoch, 0);
  assert.equal(snap.epochAck, 0);
});

test("a fresh ring starts muted with zero fill, and stays consistent after reopen", () => {
  const ring = createAudioPcmRing(16);
  assert.equal(snapshotAudioPcmRing(ring).state, AUDIO_PCM_STATE_MUTED, "nothing plays before the producer opts in");
  assert.equal(snapshotAudioPcmRing(ring).fillFrames, 0);
  const same = openAudioPcmRing(ring.sab);
  assert.equal(same.header.buffer, ring.header.buffer, "reopening shares the same SAB header");
  assert.equal(snapshotAudioPcmRing(same).state, AUDIO_PCM_STATE_MUTED);
});
