// Copyright 2026 wasm-dolphin contributors
// SPDX-License-Identifier: GPL-2.0-or-later

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as perfArtifacts from "../tools/perf-artifacts.mjs";
import { validateWgpuUploadAttribution } from "../tools/validate-wgpu-upload-attribution.mjs";

const toolsDirectory = fileURLToPath(new URL("../tools/", import.meta.url));

function temporaryDirectory(t, files = {}) {
  const directory = mkdtempSync(join(tmpdir(), "wasm-dolphin-perf-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const [name, value] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, name)), { recursive: true });
    writeFileSync(join(directory, name), JSON.stringify(value));
  }
  return directory;
}

function runTool(tool, args, { cwd, env = {} } = {}) {
  return spawnSync(process.execPath, [join(toolsDirectory, tool), ...args], {
    cwd, encoding: "utf8", env: { ...process.env, ...env }, timeout: 30_000
  });
}

test("a comparison block with a null primary metric is invalid", () => {
  const config = {
    mode: "screening", blockCount: 2, primaryMetric: "metrics.gameSpeed.mean", direction: "higher",
    minimumEffectPercent: 3, hypothesis: "Candidate improves game speed.",
    armA: { name: "baseline", params: { fastsw: 1 } },
    armB: { name: "candidate", params: { fastsw: 2 } }
  };
  const runs = perfArtifacts.buildComparisonTasklist(config).blocks[0].runs.map((task) => ({
    ...task, valid: true, invalidReasons: [],
    metrics: { gameSpeed: { mean: task.arm === "A" ? null : 50 } }
  }));
  const [block] = perfArtifacts.summarizeComparison(config, runs).blocks;
  assert.match(block.invalidReasons.join("\n"), /primary metric .* is missing or non-numeric/);
  assert.equal(perfArtifacts.summarizeNumeric([null, "", 10]).mean, 10);
});

test("a required baseline must contain every measured result", () => {
  const compare = (options) => perfArtifacts.compareToBaseline([{ name: "battle", metrics: {} }], { results: [] }, 0.05, options);
  assert.deepEqual(compare({ requireBaseline: true }).failures, ["battle: missing from baseline"]);
  assert.deepEqual(compare().warnings, ["battle: missing from baseline"]);
  assert.deepEqual(compare().failures, []);
});

test("perf-regression-gate rejects a zero sample interval", (t) => {
  const directory = temporaryDirectory(t);
  const result = runTool("perf-regression-gate.mjs", [
    "--rom", "missing.iso", "--save-state", "missing.sav", "--sample-ms", "0"
  ], { cwd: directory });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--sample-ms \(SAMPLE_MS\) must be positive/);
});

test("perf-ab rejects a backslash path and resolves the state against BASE_URL", (t) => {
  const cwd = temporaryDirectory(t);
  const env = { BASE_URL: "http://127.0.0.1:9123/" };
  const run = (saveState) => runTool("perf-ab.mjs", [
    "--filter", "x", "--pairs", "0", "--warmup", "0", "--save-state", saveState
  ], { cwd, env });
  assert.match(run("C:\\states\\race.sav").stderr, /looks like a local path/);
  assert.match(run("race.sav").stdout, /save state: http:\/\/127\.0\.0\.1:9123\/race\.sav/);
});

test("the blockmerge scorer does not call unusable trials clean", (t) => {
  const sample = (gameSpeed) => ({
    elapsedSeconds: 100, gameSpeed, presentationRawFps: 60,
    presentationLifetimeDropCount: 0, presentationLifetimeFrameCount: 10
  });
  const base = ".omx/menu-progress/blockmerge-";
  const score = (samples) => runTool("score-blockmerge-ab.mjs", [], { cwd: temporaryDirectory(t, samples) });

  const incomplete = score({
    [`${base}off-1/samples.json`]: [sample("100%")],
    [`${base}on-1/samples.json`]: [sample("110%")],
    [`${base}on-2/samples.json`]: [sample("")]
  });
  assert.equal(incomplete.status, 1);
  assert.doesNotMatch(incomplete.stdout, /NaN|CLEAN/);

  const complete = score({
    [`${base}off-1/samples.json`]: [sample("100%")],
    [`${base}on-1/samples.json`]: [sample("110%")]
  });
  assert.equal(complete.status, 0);
  assert.match(complete.stdout, /CLEAN/);
});

test("the CPU profile analyzer ignores idle time and labels core frames", (t) => {
  const node = (id, functionName, scriptId, url = "") => ({ id, callFrame: { functionName, scriptId, url } });
  const core = ["run", "tick", "read", "write", "step"].map((name, index) => node(index + 2, name, "7", "core.wasm"));
  const profile = (nodes, samples) => ({ nodes, samples, timeDeltas: samples.map(() => 1000) });
  const directory = temporaryDirectory(t, {
    "core.cpuprofile": profile([node(1, "(idle)", "0"), ...core], [2, 3, 4, 5, 6, 1]),
    "mostly-idle.cpuprofile": profile(
      [node(1, "(idle)", "0"), node(2, "draw", "3", "app.js"), node(3, "poll", "3", "app.js")],
      [1, 1, 1, 1, 1, 1, 2, 3]
    )
  });
  const { stdout } = runTool("cpu-profile-analyze.mjs", [directory]);
  assert.match(stdout, /wasm\/core\s+run/);
  assert.doesNotMatch(stdout, /parked worker/);
});

test("the JIT split analyzer fails without a block length", (t) => {
  const samples = (helper) => Array.from({ length: 8 }, (_, index) => ({
    elapsedSeconds: index, helper, jitBlockRunCount: (index + 1) * 1000, jitBlockCompileCount: 5, presentationRawFps: 60
  }));
  const directory = temporaryDirectory(t, { "missing.json": samples("jit:on"), "present.json": samples("jit:on pre:7/20") });
  assert.equal(runTool("jit-split-analyze.mjs", [join(directory, "missing.json")]).status, 1);
  assert.equal(runTool("jit-split-analyze.mjs", [join(directory, "present.json")]).status, 0);
});

test("upload attribution evidence needs at least one run and no reported failures", async (t) => {
  const codes = async (report) => {
    const outDir = temporaryDirectory(t, {
      "report.json": { headed: true, qualificationEligible: true, ...report },
      "tasklist.json": {},
      "comparison.json": {}
    });
    const { issues } = await validateWgpuUploadAttribution({ outDir });
    return issues.map((issue) => issue.code);
  };
  assert.ok((await codes({ results: [] })).includes("RUN_COUNT"));
  assert.ok((await codes({ results: [], failures: ["crashed"] })).includes("REPORT_FAILURES"));
});
