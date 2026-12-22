import {
  createAudioPcmRing,
  snapshotAudioPcmRing,
} from "./audio-pcm-ring.js";

export class AudioController {
  constructor() {
    this.context = null;
    this.gain = null;
    this.source = null;
    this.muted = true;
    // 0..1, driven by the volume dial. Mute is kept separate so the dial
    // position survives a mute/unmute round trip.
    this.volume = 1;
    this.available = false;
    this.pumpTimer = 0;
    this.pumpPending = false;
    this.nextPlayTime = 0;
    // §28cm/cu audio buffer tuning. 120ms holds clean once the CPU
    // throttle uses sleep_until (§28cr3 reverted busy-spin → audio thread
    // gets CPU during throttle waits → no starvation). 80ms is too tight
    // (probe showed 5u/4d at 80ms). 120ms is the sweet spot for audio
    // latency vs robustness. URL param ?audiolead=N (seconds, 0.05-1.0)
    // overrides. ?audiopump=N (ms, 5-100) tunes pump interval.
    const params = new URLSearchParams(window.location.search);
    this.requestedTransport = params.get("audiotransport") === "worklet" ? "worklet" : "legacy";
    this.activeTransport = "legacy";
    this.transportFallbackReason = this.requestedTransport === "worklet" ? "not-initialized" : "";
    this.workletRing = null;
    this.workletNode = null;
    this.transportBridge = null;
    this.workletWanted = this.requestedTransport === "worklet";
    this.workletInit = null;
    this.muteListener = null;
    this.resumePending = false;
    const leadParam = Number.parseFloat(params.get("audiolead") || "");
    this.targetLeadSeconds =
      Number.isFinite(leadParam) && leadParam >= 0.05 && leadParam <= 1
        ? leadParam
        : 0.12;
    this.startLeadSeconds = Math.min(0.05, this.targetLeadSeconds / 2);
    this.chunkFrames = 1024;
    const pumpParam = Number.parseInt(params.get("audiopump") || "", 10);
    this.pumpIntervalMs =
      Number.isFinite(pumpParam) && pumpParam >= 5 && pumpParam <= 100
        ? pumpParam
        : 15;
    this.stats = "audio:off";

    // §28cx main-thread contention diagnostics. The pump is driven by a
    // setInterval on the main thread; when the main thread is blocked the
    // interval is starved and the AudioContext schedule runs dry → underrun.
    // These counters (a few numbers per pump call — negligible cost) let the
    // main-thread profiler (?mainprof=1) distinguish "setInterval starved on
    // main thread" (large pump gaps) from "worker slow to answer mixAudio"
    // (large mix latency). Read via window.__audio.profile.
    this.lastPumpAt = 0;
    this.profile = {
      pumpCount: 0,
      pumpMisses: 0,
      maxGapMs: 0,
      sumGapMs: 0,
      gapSamples: 0,
      lastGapMs: 0,
      maxMixMs: 0,
      sumMixMs: 0,
      mixSamples: 0,
      pumpPendingSkipCount: 0,
      underrunCount: 0,
      overrunCount: 0,
      scheduleLeadSeconds: 0,
      scheduleDriftSeconds: 0
    };
  }

  setTransportBridge(bridge) {
    this.transportBridge = typeof bridge === "function" ? bridge : null;
  }

  setSource(source) {
    this.source = typeof source === "function" ? source : null;
    this.available = Boolean(this.source);
    this.stats = this.source ? "audio:ready" : "audio:off";
    if (!this.muted) {
      this.startPump();
      void this.pump();
    }
  }

  // Called with the new mute state on every change, so the core can stop mixing.
  setMuteListener(listener) {
    this.muteListener = typeof listener === "function" ? listener : null;
  }

  // Never rejects: audio trouble must not stop the caller from running the game.
  async setMuted(muted) {
    const next = Boolean(muted);
    this.muted = next;
    this.update();
    this.muteListener?.(next);
    try {
      if (next) {
        this.stopPump();
      } else {
        await this.ensureContext();
        // Muted again while the context was starting: that call owns the state.
        if (this.muted) return false;
      }
      if (this.activeTransport === "worklet") {
        await this.transportBridge?.({ enabled: true, muted: next, sab: this.workletRing.sab });
      } else if (!next) {
        this.startPump();
        await this.pump();
      }
    } catch (error) {
      this.fail(error);
    }
    return !this.muted && this.available;
  }

  // Whether the user can hear the game right now.
  get audible() {
    return !this.muted && this.volume > 0 && this.available && this.context?.state === "running";
  }

  fail(error) {
    this.available = false;
    this.stats = error instanceof Error ? error.message : String(error);
  }

  async ensureContext() {
    if (!this.context) {
      const AudioContext = window.AudioContext ?? window.webkitAudioContext;
      if (!AudioContext) {
        return;
      }

      if (this.requestedTransport === "worklet") {
        try {
          this.context = new AudioContext({ sampleRate: 48000 });
        } catch {
          this.context = new AudioContext();
        }
      } else {
        this.context = new AudioContext();
      }
      this.gain = this.context.createGain();
      this.gain.gain.value = this.muted ? 0 : this.volume;
      this.gain.connect(this.context.destination);
    }
    if (this.context.state !== "running") {
      this.resumeContext();
    }
    if (this.workletWanted) {
      this.workletInit ??= this.tryEnableWorkletTransport().finally(() => {
        this.workletInit = null;
      });
      await this.workletInit;
    }
  }

  // Without a user gesture (a dropped disc, a scripted mount) resume() stays
  // pending instead of rejecting, so nothing may await it. Try again on each
  // gesture until the context runs.
  resumeContext() {
    if (this.resumePending) {
      return;
    }
    this.resumePending = true;
    const context = this.context;
    const gestures = ["pointerdown", "pointerup", "keydown"];
    const resume = () => {
      context.resume().then(() => {
        for (const type of gestures) window.removeEventListener(type, resume, true);
        this.resumePending = false;
      }, () => {});
    };
    for (const type of gestures) window.addEventListener(type, resume, true);
    resume();
  }

  async tryEnableWorkletTransport() {
    const fail = (reason) => {
      this.activeTransport = "legacy";
      this.transportFallbackReason = reason;
      this.stats = `audio:legacy-fallback:${reason}`;
      return false;
    };
    this.workletWanted = false;
    if (globalThis.crossOriginIsolated !== true || typeof SharedArrayBuffer !== "function") {
      return fail("cross-origin-isolation-required");
    }
    if (!this.context?.audioWorklet || typeof globalThis.AudioWorkletNode !== "function") {
      return fail("audio-worklet-unavailable");
    }
    if (this.context.sampleRate !== 48000) return fail(`sample-rate-${this.context.sampleRate}`);
    if (!this.transportBridge) return fail("producer-bridge-unavailable");
    let activated = false;
    try {
      this.workletRing = createAudioPcmRing();
      await this.context.audioWorklet.addModule(
        new URL("./audio-worklet-processor.js", import.meta.url).href
      );
      const node = new AudioWorkletNode(this.context, "dolphin-pcm", {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { sab: this.workletRing.sab },
      });
      // The processor can fail while the producer is still being installed.
      let processorFailed = false;
      node.onprocessorerror = () => {
        processorFailed = true;
        if (this.activeTransport === "worklet") void this.fallbackFromWorklet("processor-error");
      };
      node.connect(this.gain);
      this.workletNode = node;
      const activation = await this.transportBridge({
        enabled: true,
        muted: this.muted,
        sab: this.workletRing.sab,
      });
      activated = Boolean(typeof activation === "object" ? activation?.active : activation);
      if (!activated) {
        const reason = typeof activation === "object" ? activation?.reason : "";
        // No disc yet, so there is no producer to refuse: ask again on the next unmute.
        this.workletWanted = reason === "core-not-loaded";
        throw new Error(`producer-rejected${reason ? `:${reason}` : ""}`);
      }
      if (processorFailed) throw new Error("processor-error");
      this.activeTransport = "worklet";
      this.transportFallbackReason = "";
      this.stats = "audio:worklet-ready";
      this.stopPump();
      return true;
    } catch (error) {
      this.dropWorkletNode();
      if (activated) this.stopWorkletProducer();
      return fail(`worklet-init:${error instanceof Error ? error.message : String(error)}`);
    }
  }

  dropWorkletNode() {
    this.workletNode?.disconnect?.();
    this.workletNode = null;
    this.workletRing = null;
  }

  // Best effort: the page plays through the legacy pump whether or not the
  // worker confirms, and a dead worker cannot confirm.
  stopWorkletProducer() {
    Promise.resolve(this.transportBridge?.({ enabled: false, muted: this.muted, sab: null }))
      .catch(() => {});
  }

  async fallbackFromWorklet(reason) {
    this.activeTransport = "legacy";
    this.transportFallbackReason = reason;
    this.stats = `audio:legacy-fallback:${reason}`;
    this.dropWorkletNode();
    this.stopWorkletProducer();
    if (!this.muted) {
      this.startPump();
      await this.pump();
    }
  }

  update() {
    if (!this.context || !this.gain) {
      return;
    }

    const now = this.context.currentTime;
    this.gain.gain.setTargetAtTime(this.muted ? 0 : this.volume, now, 0.01);
  }

  startPump() {
    if (this.pumpTimer || this.muted || !this.source) {
      return;
    }

    // Running dry while the pump was stopped is not an underrun.
    if (this.context && this.nextPlayTime < this.context.currentTime) {
      this.nextPlayTime = 0;
    }
    this.pumpTimer = window.setInterval(() => {
      void this.pump();
    }, this.pumpIntervalMs);
  }

  stopPump() {
    if (!this.pumpTimer) {
      return;
    }

    window.clearInterval(this.pumpTimer);
    this.pumpTimer = 0;
    // The time until the next start is not a missed tick.
    this.lastPumpAt = 0;
  }

  async pump() {
    // Record cadence BEFORE the early-return guards so we capture every
    // setInterval firing — including the ticks that no-op because a prior
    // pump is still pending. A gap ≫ pumpIntervalMs means the main thread
    // starved this timer (the underrun smoking gun).
    const pumpEnteredAt = performance.now();
    if (this.lastPumpAt) {
      const gap = pumpEnteredAt - this.lastPumpAt;
      const p = this.profile;
      p.lastGapMs = gap;
      p.sumGapMs += gap;
      p.gapSamples += 1;
      if (gap > p.maxGapMs) p.maxGapMs = gap;
      if (gap > this.pumpIntervalMs * 2) p.pumpMisses += 1;
    }
    this.lastPumpAt = pumpEnteredAt;
    this.profile.pumpCount += 1;

    if (this.pumpPending) {
      this.profile.pumpPendingSkipCount += 1;
      return;
    }
    if (this.muted || !this.source || !this.context || !this.gain) {
      return;
    }
    // A suspended context has a frozen clock, so queued chunks would only pile up.
    if (this.context.state !== "running") {
      this.resumeContext();
      return;
    }

    this.pumpPending = true;
    try {
      const now = this.context.currentTime;
      if (this.nextPlayTime > 0 && this.nextPlayTime < now) {
        this.profile.underrunCount += 1;
        this.nextPlayTime = 0;
      }
      if (this.nextPlayTime - now > this.targetLeadSeconds + this.chunkFrames / 48000) {
        this.profile.overrunCount += 1;
      }

      let scheduled = 0;
      const horizon = now + this.targetLeadSeconds;
      while (!this.muted && this.nextPlayTime < horizon && scheduled < 6) {
        // mixAudio is a postMessage round-trip to the worker; time it so the
        // profiler can attribute slow chunks to a busy worker vs. main-thread
        // starvation (which shows up as pump-gap, recorded above).
        const mixT0 = performance.now();
        const chunk = await this.source(this.chunkFrames);
        const mixMs = performance.now() - mixT0;
        const p = this.profile;
        p.sumMixMs += mixMs;
        p.mixSamples += 1;
        if (mixMs > p.maxMixMs) p.maxMixMs = mixMs;
        if (!this.scheduleChunk(chunk)) {
          break;
        }
        scheduled += 1;
      }
    } catch (error) {
      this.fail(error);
    } finally {
      this.pumpPending = false;
    }
  }

  scheduleChunk(chunk) {
    if (!chunk?.available || !chunk.samples || !this.context || !this.gain) {
      this.available = false;
      this.stats = chunk?.stats || "audio:unavailable";
      return false;
    }

    const channels = Math.min(2, Math.max(1, Number(chunk.channels) || 2));
    const sampleRate = Math.max(8000, Number(chunk.sampleRate) || this.context.sampleRate || 48000);
    const frames = Math.max(0, Math.min(Number(chunk.frames) || 0, this.chunkFrames * 4));
    const samples = chunk.samples instanceof Int16Array ? chunk.samples : new Int16Array(chunk.samples);
    const usableFrames = Math.min(frames, Math.floor(samples.length / channels));
    if (usableFrames <= 0) {
      this.available = Boolean(chunk.available);
      this.stats = chunk.stats || "audio:empty";
      return false;
    }

    const buffer = this.context.createBuffer(channels, usableFrames, sampleRate);
    for (let channel = 0; channel < channels; channel += 1) {
      const output = buffer.getChannelData(channel);
      for (let frame = 0; frame < usableFrames; frame += 1) {
        output[frame] = samples[frame * channels + channel] / 32768;
      }
    }

    const node = this.context.createBufferSource();
    node.buffer = buffer;
    node.connect(this.gain);
    // Chain onto the queued audio while there is any; the start lead is only for
    // (re)starting from silence.
    const currentTime = this.context.currentTime;
    const startAt = this.nextPlayTime > currentTime
      ? this.nextPlayTime
      : currentTime + this.startLeadSeconds;
    node.start(startAt);
    this.nextPlayTime = startAt + usableFrames / sampleRate;
    this.profile.scheduleLeadSeconds = this.nextPlayTime - this.context.currentTime;
    this.profile.scheduleDriftSeconds = this.profile.scheduleLeadSeconds - this.targetLeadSeconds;
    this.available = true;
    this.stats = chunk.stats || `audio:frames:${usableFrames}`;
    return true;
  }

  setVolume(value) {
    const next = Math.min(1, Math.max(0, Number(value) || 0));
    this.volume = next;
    // Turning the dial up from silence implies wanting sound.
    const muted = next === 0;
    if (muted === this.muted) this.update();
    else void this.setMuted(muted);
    return this.volume;
  }

  label() {
    if (!this.available) return "Audio off";
    if (this.muted) return "Muted";
    return this.context?.state === "running" ? "Audio" : "Audio waiting for a click";
  }

  causalTelemetry() {
    const p = this.profile;
    const workletRing = this.workletRing ? snapshotAudioPcmRing(this.workletRing) : null;
    return {
      requestedTransport: this.requestedTransport,
      activeTransport: this.activeTransport,
      transportFallbackReason: this.transportFallbackReason,
      workletRing,
      pumpCount: p.pumpCount,
      pumpPendingSkipCount: p.pumpPendingSkipCount,
      pumpMissCount: p.pumpMisses,
      pumpGapLastMs: p.lastGapMs,
      pumpGapAverageMs: p.gapSamples > 0 ? p.sumGapMs / p.gapSamples : 0,
      pumpGapMaxMs: p.maxGapMs,
      mixRoundTripAverageMs: p.mixSamples > 0 ? p.sumMixMs / p.mixSamples : 0,
      mixRoundTripMaxMs: p.maxMixMs,
      underrunCount: this.activeTransport === "worklet"
        ? workletRing?.underrunEvents || 0
        : p.underrunCount,
      overrunCount: p.overrunCount,
      scheduleLeadSeconds: p.scheduleLeadSeconds,
      scheduleDriftSeconds: p.scheduleDriftSeconds
    };
  }
}
