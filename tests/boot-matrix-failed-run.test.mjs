import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

// boot-matrix.mjs starts a browser when imported, so evaluate its functions on
// their own.
const source = await readFile(new URL("../tools/boot-matrix.mjs", import.meta.url), "utf8");

function extract(...names) {
  return names.map((name) => {
    const match = source.match(new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`));
    assert.ok(match, `${name} must exist in boot-matrix.mjs`);
    return match[0];
  }).join("\n");
}

function harness({ brightAfter = 0, sampleError = null, coreFps = 60 } = {}) {
  let brightChecks = 0;
  let sampleCount = 0;
  const page = {
    on() {}, async goto() {}, async evaluate() {}, async setInputFiles() {}, async click() {},
    async waitForTimeout() {}, async screenshot() {}, async close() {},
    keyboard: { async down() {}, async up() {} },
  };
  return vm.createContext({
    path, outDir: "out", durationSeconds: 8, mountTimeoutSeconds: 1,
    browser: { newPage: async () => page },
    mkdir: async () => {}, writeFile: async () => {}, captureCanvas: async () => {},
    buildUrl: () => ({ href: "" }), safeSlug: (name) => name,
    waitForAppReady: async () => true, waitForMount: async () => {},
    makeBootInputScript: () => [],
    isBright: async () => brightChecks++ >= brightAfter,
    readSample: async () => {
      if (sampleError) throw sampleError;
      return { coreFps, gameSpeed: 100, visibleHash: ++sampleCount, mountNote: "" };
    },
  });
}

const helpers = ["runOne", "classify", "median", "numeric", "round1"];
const disc = { name: "disc", file: "disc.iso", ext: "iso", size: 1 };

test("a run that dies after the mount is run-error and carries no speed", async () => {
  const context = harness({ sampleError: new Error("Target closed") });
  vm.runInContext(extract(...helpers), context);
  const result = await context.runOne(disc, 0);
  assert.equal(result.verdict, "run-error");
  // perf-ab scores every row whose medianGameSpeed is a number.
  assert.equal(JSON.parse(JSON.stringify(result)).medianGameSpeed, undefined);
});

test("a canvas that lights up after the pre-run poll is not black", async () => {
  const context = harness({ brightAfter: 42 });
  vm.runInContext(extract(...helpers), context);
  const result = await context.runOne(disc, 0);
  assert.equal(result.verdict, "boots");
  assert.equal(result.medianGameSpeed, 100);
});

test("a canvas that never lights up is black", async () => {
  const context = harness({ brightAfter: Infinity });
  vm.runInContext(extract(...helpers), context);
  assert.equal((await context.runOne(disc, 0)).verdict, "black");
});

test("pipes and newlines in names and errors keep the report table aligned", async () => {
  const files = new Map();
  const context = vm.createContext({
    path, outDir: "out", baseUrl: "", libraryDir: "", durationSeconds: 1, videoMode: "", presenter: "",
    results: [{
      name: "A | B", ext: "iso", verdict: "run-error", gameId: "", gameTitle: "Line 1\nLine 2",
      mountMs: 5, distinctHashes: 0, error: "x | y",
    }],
    writeFile: async (file, text) => { files.set(path.basename(file), text); },
  });
  const cell = /function tableCell/.test(source) ? ["tableCell"] : [];
  vm.runInContext(extract("writeReport", "tally", ...cell), context);
  await context.writeReport();
  const row = files.get("results.md").split("\n").find((line) => line.startsWith("| A"));
  assert.equal(
    row,
    "| A \\| B | iso | run-error | — | Line 1 Line 2 | 5 | 0 | — | — | x \\| y |"
  );
});
