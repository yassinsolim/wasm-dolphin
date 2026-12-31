// Copyright 2026 wasm-dolphin contributors
// SPDX-License-Identifier: GPL-2.0-or-later

import assert from "node:assert/strict";
import test from "node:test";

import { MainThreadProfiler } from "../src/main-profiler.js";

// The profiler only reads browser globals inside its methods, so a minimal
// fake window/document installed per test is enough to exercise the pure
// aggregation logic (LoAF recording, rAF cadence buckets, summary shape).
function installBrowser({
  search = "?mainprof=1",
  audioProfile = null,
  host = null,
  frameInfo = null,
} = {}) {
  globalThis.window = {
    location: { search, href: "http://127.0.0.1:8080/" },
    setIntervals: [],
    clearInterval(id) {},
    setInterval(callback, ms) {
      return 4242;
    },
    performance: undefined // resolved via globalThis.performance
  };
  globalThis.document = {
    createElement() {
      return { id: "", style: {}, textContent: "" };
    },
    body: { appendChild() {} }
  };
  if (audioProfile) globalThis.window.__audio = { profile: audioProfile };
  if (host) globalThis.window.__host = host;
  if (frameInfo) globalThis.window.__lastFrameInfo = frameInfo;
  return {
    cleanup() {
      delete globalThis.window;
      delete globalThis.document;
    }
  };
}

test("constructor without ?mainprof=1 disables itself and start() is a no-op", () => {
  installBrowser({ search: "" });
  const profiler = new MainThreadProfiler();
  assert.equal(profiler.enabled, false);
  profiler.start();
  assert.equal(profiler.loafSupported, false);
  assert.equal(profiler.longtaskFallback, false);
  assert.equal(profiler.rafFrames, 0);
  assert.equal(profiler._rafId, 0, "no rAF loop is scheduled while disabled");
});

test("LoAF entries feed count/total/max/over-33 and per-script attribution", () => {
  const { cleanup } = installBrowser();
  try {
    const profiler = new MainThreadProfiler();
    assert.equal(profiler.loafSupported, false, "node:test has no PerformanceObserver");

    profiler._recordLoaf({
      duration: 60,
      blockingDuration: 55,
      startTime: 1000,
      styleAndLayoutStart: 1010,
      scripts: [
        { duration: 40, sourceFunctionName: "frameLoop", sourceURL: "http://127.0.0.1:8080/src/app.js", invokerType: "user-callback" },
        { duration: 5, forcedStyleAndLayoutDuration: 4 }
      ]
    });
    profiler._recordLoaf({ duration: 30, startTime: 2000, blockingDuration: 10 });

    assert.equal(profiler.loafCount, 2);
    assert.equal(profiler.loafTotalMs, 90);
    assert.equal(profiler.loafBlockingMs, 65);
    assert.equal(profiler.loafMaxMs, 60);
    assert.equal(profiler.loafMaxAt, 1000);
    // only the 60ms frame crosses two 60Hz budgets (33.3ms)
    assert.equal(profiler.loafOver33, 1);
    // style/layout tail is 60 + 10 - 10 = 50 for the first frame, 0 for the second
    assert.equal(profiler.loafStyleLayoutMs, 50);
    const top = profiler.topScripts(3);
    assert.equal(top.length, 2);
    assert.match(top[0].key, /user-callback#frameLoop \(app\.js\)/);
    assert.equal(top[0].totalMs, 40);
    assert.equal(top[0].maxMs, 40);
    assert.equal(top[0].count, 1);
    // forced-layout time is only attributed to the script that reported it
    assert.equal(top[0].forcedLayoutMs, 0);
    assert.equal(top[1].forcedLayoutMs, 4);
    // second script has no invoker at all → "unknown" bucket
    assert.equal(top[1].key, "unknown");
    assert.equal(top[1].totalMs, 5);
  } finally {
    cleanup();
  }
});

test("rAF cadence buckets separate vsync, mild and severe frame gaps", () => {
  const { cleanup } = installBrowser();
  try {
    // Drive the real rAF loop through a stubbed requestAnimationFrame so the
    // production tick closure itself accumulates the cadence stats.
    const pending = [];
    globalThis.requestAnimationFrame = (callback) => {
      pending.push(callback);
      return pending.length;
    };
    globalThis.cancelAnimationFrame = () => {};
    try {
      const profiler = new MainThreadProfiler();
      profiler.enabled = true;
      profiler._startRafCadence();
      assert.equal(pending.length, 1, "the loop primed one callback");

      let frame = pending.shift();
      frame(10);
      // explicit ts sequence avoids float drift: primed at 10, then
      // 26.7, 43.4, 73.4, 193.4 — max gap 120ms.
      const stamps = [26.7, 43.4, 73.4, 193.4];
      for (const ts of stamps) {
        frame = pending.shift();
        frame(ts);
      }
      assert.equal(profiler.rafFrames, 4);
      assert.equal(Math.round(profiler.rafGapMaxMs), 120);
      assert.equal(profiler.rafGapOver33, 1);
      assert.equal(profiler.rafGapOver100, 1);
      assert.deepEqual(Array.from(profiler.rafGapBuckets), [2, 0, 1, 0, 0, 1]);
      const s = profiler.summary();
      assert.ok(s.raf.effectiveFps > 0);
      assert.equal(s.raf.over33, 1);
      assert.equal(s.raf.over100, 1);
    } finally {
      delete globalThis.requestAnimationFrame;
      delete globalThis.cancelAnimationFrame;
    }
  } finally {
    cleanup();
  }
});

test("_bumpScript keeps worst-case max and aggregates totals per key", () => {
  const { cleanup } = installBrowser();
  try {
    const profiler = new MainThreadProfiler();
    profiler._bumpScript("setInterval (audio.js)", 12);
    profiler._bumpScript("setInterval (audio.js)", 30);
    profiler._bumpScript("setInterval (audio.js)", 8);
    profiler._bumpScript("event-listener (input.js)", 3);
    const top = profiler.topScripts(5);
    assert.equal(top[0].key, "setInterval (audio.js)");
    assert.equal(top[0].totalMs, 50);
    assert.equal(top[0].maxMs, 30);
    assert.equal(top[0].count, 3);
    assert.equal(top[1].totalMs, 3);
    // topScripts(n) slices
    assert.equal(profiler.topScripts(1).length, 1);
  } finally {
    cleanup();
  }
});

test("summary reads live audio pump stats and host stall counters with JS attribution", () => {
  const { cleanup } = installBrowser({
    audioProfile: {
      pumpCount: 10,
      pumpMisses: 2,
      maxGapMs: 40,
      sumGapMs: 250,
      gapSamples: 10,
      maxMixMs: 6,
      sumMixMs: 30,
      mixSamples: 6,
      underrunCount: 3,
      overrunCount: 1,
      scheduleLeadSeconds: 0.02,
      scheduleDriftSeconds: -0.01
    },
    host: {
      _mainStallCount: 3,
      _mainStallWorstMs: 25,
      _sabStallCount: 1,
      _sabStallWorstMs: 22,
      adapter: { _msgStallCount: 6, _msgStallWorstMs: 18 }
    }
  });
  try {
    const profiler = new MainThreadProfiler();
    profiler.rafGapOver33 = 5;
    const s = profiler.summary();
    assert.equal(s.audio.pumpCount, 10);
    assert.equal(s.audio.misses, 2);
    assert.equal(s.audio.avgGapMs, 25);
    assert.equal(s.audio.maxGapMs, 40);
    assert.equal(s.audio.avgMixMs, 5);
    assert.equal(s.audio.maxMixMs, 6);
    assert.equal(s.audio.underruns, 3);
    assert.equal(s.audio.overruns, 1);
    assert.equal(s.audio.leadSeconds, 0.02);
    assert.equal(s.audio.driftSeconds, -0.01);

    const h = s.hostStalls;
    assert.equal(h.loop, 3);
    assert.equal(h.loopWorst, 25);
    assert.equal(h.sab, 1);
    assert.equal(h.msg, 6);
    assert.equal(h.msgWorst, 18);
    assert.equal(h.jsTotal, 10);
    assert.equal(h.rafOver33, 5);
    assert.equal(h.jsExplainsPct, 100, "10 JS stalls over 5 rAF>33 gaps → capped at 100%");

    // without causal telemetry the presentation queue falls back to helper parsing
    assert.equal(s.presentationQueue.underrun, "?");
    assert.equal(s.presentationQueue.drop, "?");
  } finally {
    cleanup();
  }
});

test("summary prefers causal telemetry underrun/drop counts over helper-string fallback", () => {
  const { cleanup } = installBrowser({
    frameInfo: { ppcWasmHelperStats: "underrun:7 drop:9" }
  });
  try {
    const profiler = new MainThreadProfiler();
    let s = profiler.summary();
    assert.equal(s.presentationQueue.underrun, "7");
    assert.equal(s.presentationQueue.drop, "9");

    // a causal telemetry object wins over the regex fallback
    globalThis.window.__lastFrameInfo.causalTelemetry = {
      presentation: { underrunCount: 12, droppedFrameCount: 4 }
    };
    s = profiler.summary();
    assert.equal(s.presentationQueue.underrun, 12);
    assert.equal(s.presentationQueue.drop, 4);
  } finally {
    cleanup();
  }
});

test("unreachable audio profile and host yield null summary sections, not throws", () => {
  const { cleanup } = installBrowser();
  try {
    const profiler = new MainThreadProfiler();
    const s = profiler.summary();
    assert.equal(s.audio, null);
    assert.equal(s.hostStalls, null);
    assert.equal(s.loaf, null, "no PerformanceObserver in node → not LoAF-supported");
    assert.equal(s.longtask, null, "not longtask-fallback either");
    assert.equal(s.presentationQueue.underrun, "?");
    assert.deepEqual(s.topScripts, []);
    assert.equal(s.raf.effectiveFps, 0, "no frames sampled yet");
  } finally {
    cleanup();
  }
});

test("longtask fallback attribution aggregates container names and durations", () => {
  const { cleanup } = installBrowser();
  try {
    const profiler = new MainThreadProfiler();
    // Simulate the longtask branch: entries with attribution containers
    const entries = [
      { duration: 60, attribution: [{ name: "script", containerSrc: "http://127.0.0.1:8080/src/app.js" }] },
      { duration: 55, attribution: [{ name: "script", containerSrc: "http://127.0.0.1:8080/src/app.js" }] },
      { duration: 51, attribution: [] }
    ];
    for (const entry of entries) {
      profiler.longtaskCount += 1;
      profiler.longtaskTotalMs += entry.duration;
      if (entry.duration > profiler.longtaskMaxMs) profiler.longtaskMaxMs = entry.duration;
      const attr = entry.attribution?.[0];
      const key = attr
        ? `${attr.name || "task"} (${attr.containerSrc ? "app.js" : ""})`
        : "longtask";
      profiler._bumpScript(key, entry.duration);
    }
    assert.equal(profiler.longtaskCount, 3);
    assert.equal(profiler.longtaskTotalMs, 166);
    assert.equal(profiler.longtaskMaxMs, 60);
    const top = profiler.topScripts(5);
    assert.equal(top[0].count, 2, "two same-container tasks share a key");
    assert.equal(top[1].key, "longtask");
  } finally {
    cleanup();
  }
});

test("stop() is idempotent and never cancels recycled ids", () => {
  const { cleanup } = installBrowser();
  try {
    const profiler = new MainThreadProfiler();
    let disconnected = 0;
    profiler._observers.push({ disconnect: () => { disconnected += 1; } });
    profiler._rafId = 7;
    profiler._printTimer = 8;
    profiler._hudTimer = 9;
    const cancelledRaf = [];
    const clearedIntervals = [];
    const origRaf = globalThis.cancelAnimationFrame;
    globalThis.cancelAnimationFrame = (id) => { cancelledRaf.push(id); };
    const origClear = globalThis.clearInterval;
    globalThis.clearInterval = (id) => { clearedIntervals.push(id); };
    try {
      profiler.stop();
      profiler.stop();
    } finally {
      if (origRaf !== undefined) globalThis.cancelAnimationFrame = origRaf;
      if (origClear !== undefined) globalThis.clearInterval = origClear;
    }
    assert.equal(disconnected, 1, "each observer disconnected exactly once");
    assert.deepEqual(profiler._observers, []);
    // the second stop() only saw zeroed handles (spec no-ops), never the live ids again
    assert.deepEqual(cancelledRaf, [7, 0], "second stop() sees only zeroed handles (spec no-op)");
    assert.deepEqual(clearedIntervals, [8, 9, 0, 0]);
    assert.equal(profiler._rafId, 0);
    assert.equal(profiler._printTimer, 0);
    assert.equal(profiler._hudTimer, 0);
  } finally {
    cleanup();
  }
});
