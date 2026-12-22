import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const run = (script, args = [], options = {}) =>
  spawnSync(process.execPath, [script, ...args], { encoding: "utf8", ...options });

test("validators run when their path goes through a directory link", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "tool-entry-"));
  const link = join(directory, "tools");
  symlinkSync(join(root, "tools"), link, "junction");
  t.after(() => {
    unlinkSync(link);
    rmSync(directory, { recursive: true, force: true });
  });
  for (const script of [
    "validate-wgpu-scheduling-screening.mjs",
    "validate-wgpu-ubo-screening.mjs",
    "jit-diagnostics-analyze.mjs",
  ]) {
    // Required arguments are missing, so a script that really ran must fail.
    const result = run(join(link, script));
    assert.notEqual(result.status, 0, `${script} did nothing and reported success`);
    assert.notEqual(result.stderr, "", script);
  }
});

test("JIT analysis fails on a summary without helper counters", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "jit-diagnostics-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const summary = join(directory, "summary.json");
  writeFileSync(summary, "{}");
  const result = run(join(root, "tools/jit-diagnostics-analyze.mjs"), ["--summary", summary]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /no WASM JIT helper counters/);
  assert.equal(result.stdout, "");
});

test("the prebuilt-cache build does not delete a directory that contains the checkout", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "jit-cache-guard-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const checkout = join(directory, "checkout");
  const sentinel = join(directory, "sentinel");
  mkdirSync(checkout);
  writeFileSync(sentinel, "keep");
  const result = run(join(root, "tools/build-prebuilt-jit-cache.mjs"), [], {
    cwd: checkout,
    env: { ...process.env, PROBE_PERSIST_DIR: ".." },
  });
  assert.notEqual(result.status, 0);
  assert.ok(existsSync(sentinel), "files next to the checkout were deleted");
  assert.match(result.stderr, /Refusing to delete PROBE_PERSIST_DIR/);
});

test("the producer profile comparison measures the WGPU backend", () => {
  const config = JSON.parse(readFileSync(
    join(root, "tools/perf-configs/wgpu-producer-profile-overhead.json"), "utf8"
  ));
  // The gate falls back to the software renderer, which has no WGPU producer.
  for (const arm of [config.armA, config.armB]) {
    assert.equal(arm.params.video, "wgpu", arm.name);
    assert.equal(arm.params.presenter, "webgpu", arm.name);
  }
});
