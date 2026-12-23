// Copyright 2026 Dolphin Emulator Project (wasm-dolphin fork)
// SPDX-License-Identifier: GPL-2.0-or-later

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const TOOLS = fileURLToPath(new URL("../tools/", import.meta.url));
const LEVERS = {
  DISABLE: "disable",
  REDISPATCH: "redispatch",
  BLOCKMERGE: "blockmerge",
  REGALLOC: "regalloc",
  SHORTPREFIX: "shortprefix",
  SMEARCOMPILE: "smearcompile",
  FASTMEMHOIST: "fastmemhoist",
};

// The product code that turns the page URL into the JIT disable mask.
const hostSource = (await readFile(new URL("../src/core-host.js", import.meta.url), "utf8"))
  .replace(/\r\n/g, "\n");
const bitsSource = hostSource.match(/const CACHED_INTERPRETER_DISABLE_BITS = [\s\S]*?\n\}\)?;/)?.[0];
const maskSource = hostSource.match(/function requestedCachedInterpreterDisableMask\(\) \{[\s\S]*?\n\}/)?.[0];
assert.ok(bitsSource && maskSource, "JIT lever parsing moved in src/core-host.js");
const { bits, maskFor } = new Function(`
  let window;
  ${bitsSource}
  ${maskSource}
  return {
    bits: CACHED_INTERPRETER_DISABLE_BITS,
    maskFor(search) {
      window = { location: { search } };
      return requestedCachedInterpreterDisableMask();
    },
  };
`)();
const SHIPPED = maskFor("");

// Runs a launcher beside a stub validator and returns the mask its run would use.
async function launchedMask(t, launcher, inherited = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "jit-launcher-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await copyFile(path.join(TOOLS, launcher), path.join(directory, launcher));
  await writeFile(
    path.join(directory, "menu-progress-validate.mjs"),
    "process.stdout.write(JSON.stringify(process.env));\n"
  );
  const env = { ...process.env };
  for (const name of Object.keys(LEVERS)) delete env[name];
  const result = spawnSync(process.execPath, [path.join(directory, launcher)], {
    encoding: "utf8",
    env: { ...env, ...inherited },
  });
  assert.equal(result.status, 0, result.stderr);
  const launched = JSON.parse(result.stdout);
  // Same rule as menu-progress-validate.mjs: a set lever becomes a URL parameter.
  const params = new URLSearchParams();
  for (const [name, param] of Object.entries(LEVERS)) {
    if (launched[name]) params.set(param, launched[name]);
  }
  return maskFor(`?${params}`);
}

test("the C1 baseline runs with the register cache off", async (t) => {
  assert.equal(await launchedMask(t, "_run-c1base.mjs"), (SHIPPED | bits.regalloc) >>> 0);
});

test("the cold-boot pair compares re-dispatch off with re-dispatch on", async (t) => {
  assert.equal(await launchedMask(t, "_run-coldboot-on.mjs"), SHIPPED);
  assert.equal(
    await launchedMask(t, "_run-coldboot-off.mjs"),
    (SHIPPED | bits.blockredispatch) >>> 0
  );
});

test("shipped-default launchers ignore JIT levers left in the environment", async (t) => {
  const inherited = {
    DISABLE: "1",
    REDISPATCH: "0",
    BLOCKMERGE: "1",
    REGALLOC: "0",
    SHORTPREFIX: "1",
    FASTMEMHOIST: "1",
  };
  assert.equal(await launchedMask(t, "_run-audit-shipped.mjs", inherited), SHIPPED);
  for (const launcher of ["_run-longdur-shipped.mjs", "_run-longdur-shipped-02.mjs"]) {
    assert.equal(
      await launchedMask(t, launcher, { ...inherited, SMEARCOMPILE: "0" }),
      SHIPPED,
      launcher
    );
  }
});

test("the runloop probe can still turn compile smearing off in the audit launcher", async (t) => {
  assert.equal(
    await launchedMask(t, "_run-audit-shipped.mjs", { SMEARCOMPILE: "0" }),
    (SHIPPED | bits.smearcompile) >>> 0
  );
});

test("the re-dispatch-on launchers ignore an inherited REDISPATCH=0", async (t) => {
  for (const launcher of ["_run-jitsplit-on.mjs", "_run-jitsplit-on2.mjs"]) {
    assert.equal(await launchedMask(t, launcher, { REDISPATCH: "0" }), SHIPPED, launcher);
  }
});
