import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decodePrebuiltCache } from "../src/prebuilt-jit-cache-format.js";

const exporter = fileURLToPath(new URL("../tools/export-prebuilt-jit-cache.mjs", import.meta.url));
const identityUrl = new URL("../src/jit-cache-identity.js", import.meta.url).href;

// The exporter resolves Playwright from <cwd>/.omx first. This stand-in runs
// the page function in-process against an IndexedDB holding three modules, and
// FAIL_AFTER makes the cursor fail once that many have been read.
const fakePlaywright = `
import { JIT_CACHE_ENTRY_KEY_SCHEMA, canonicalWasmBlockKey } from ${JSON.stringify(identityUrl)};
const failAfter = Number(process.env.FAIL_AFTER ?? Infinity);
const rows = [];
for (const seed of [1, 2, 3]) {
  const bytes = new Uint8Array([0, 0x61, 0x73, 0x6d, seed]);
  rows.push([await canonicalWasmBlockKey(bytes), bytes]);
}
const metadata = process.env.EMPTY_PROFILE ? {} : {
  buildFingerprint: "dolphin-core-sha256-v1:" + "a".repeat(64),
  entryKeySchema: JIT_CACHE_ENTRY_KEY_SCHEMA
};
function openCursor() {
  const request = {};
  let index = 0;
  const step = () => queueMicrotask(() => {
    if (index === failAfter) {
      request.error = new Error("simulated read failure");
      request.onerror?.({ target: request });
      return;
    }
    const row = rows[index++];
    request.result = row ? { key: row[0], value: row[1], continue: step } : null;
    request.onsuccess({ target: request });
  });
  step();
  return request;
}
function get(key) {
  const request = { result: metadata[key] };
  queueMicrotask(() => request.onsuccess());
  return request;
}
const db = { transaction: () => ({ objectStore: () => ({ openCursor, get }) }) };
globalThis.indexedDB = {
  open() {
    const request = { result: db };
    queueMicrotask(() => request.onsuccess());
    return request;
  }
};
export const chromium = {
  launchPersistentContext: async () => ({
    newPage: async () => ({ goto: async () => {}, evaluate: (fn, arg) => fn(arg) }),
    close: async () => {}
  })
};
`;

async function runExporter(t, env) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "wasm-dolphin-export-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const playwright = path.join(cwd, ".omx", "browser-probe", "node_modules", "playwright");
  await mkdir(playwright, { recursive: true });
  await writeFile(path.join(playwright, "index.mjs"), fakePlaywright);

  const outDir = path.join(cwd, "out");
  const outPath = path.join(outDir, "prebuilt-jit-cache.bin");
  const childEnv = { ...process.env, PROBE_PERSIST_DIR: cwd, OUT_PATH: outPath, ...env };
  for (const name of ["TARGET_FINGERPRINT", "MAX_ENTRIES", "BASE_URL"]) delete childEnv[name];
  const run = () => spawnSync(process.execPath, [exporter], { cwd, env: childEnv, encoding: "utf8" });
  return { run, outDir, outPath };
}

test("a complete cache read is exported with no temporary file left behind", async (t) => {
  const { run, outDir, outPath } = await runExporter(t, {});
  const result = run();

  assert.equal(result.status, 0, result.stderr);
  const bytes = await readFile(outPath);
  const decoded = decodePrebuiltCache(new Uint8Array(bytes).buffer);
  assert.equal(decoded.entries.length, 3);
  assert.deepEqual(await readdir(outDir), ["prebuilt-jit-cache.bin"]);
});

test("a cache read that fails part way exports nothing", async (t) => {
  const { run, outPath } = await runExporter(t, { FAIL_AFTER: "2" });
  const result = run();

  assert.notEqual(result.status, 0, "a truncated cache was exported as a success");
  assert.match(result.stderr, /failed after 2 modules: simulated read failure/);
  assert.equal(existsSync(outPath), false);
});

test("a profile without a cache still explains the missing validator step", async (t) => {
  const { run } = await runExporter(t, { EMPTY_PROFILE: "1" });
  const result = run();

  assert.equal(result.status, 2);
  assert.match(result.stderr, /no buildFingerprint in IDB/);
});
