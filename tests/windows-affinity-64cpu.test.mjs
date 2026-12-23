// Copyright 2026 Dolphin Emulator Project (wasm-dolphin fork)
// SPDX-License-Identifier: GPL-2.0-or-later

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import * as affinity from "../tools/windows-process-affinity.mjs";

const ALL_64_CPUS = "0xffffffffffffffff";

test("a machine with 64 logical CPUs can snapshot, apply and restore its mask", async () => {
  let currentMask = ALL_64_CPUS;
  const launched = await affinity.launchWithWindowsCpuAffinity(
    async () => currentMask,
    affinity.parseWindowsCpuAffinityMask("0x8000000000000001", "win32"),
    {
      platform: "win32",
      processId: 42,
      runPowerShell: async (operation, details) => {
        if (operation === "set") currentMask = details.mask;
        return currentMask;
      },
    }
  );
  assert.equal(launched.value, "0x8000000000000001");
  assert.equal(launched.cpuAffinity.restored.mask, ALL_64_CPUS);
  assert.equal(currentMask, ALL_64_CPUS);
});

test("a mask wider than one processor group is rejected", () => {
  assert.throws(
    () => affinity.parseWindowsCpuAffinityMask("0x10000000000000000", "win32"),
    /between 1 and 0xffffffffffffffff/
  );
});

test("the PowerShell script reads and sets masks that use CPU 63", {
  skip: process.platform !== "win32" && "needs Windows PowerShell",
}, () => {
  // A stand-in for Get-Process, so no real process affinity is touched.
  const fakeProcess =
    "$fake=[pscustomobject]@{ProcessorAffinity=[IntPtr]::new([Int64]-1)};" +
    "$fake|Add-Member ScriptMethod Refresh {};" +
    "function Get-Process { $fake };";
  const run = (operation, details) => {
    const script = affinity.affinityPowerShellScript(operation, { processId: 42, ...details });
    const result = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", `& { ${fakeProcess} ${script} }`],
      { encoding: "utf8", windowsHide: true }
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  assert.equal(run("read", {}), ALL_64_CPUS);
  assert.equal(run("set", { mask: "0x8000000000000001" }), "0x8000000000000001");
  assert.equal(run("set", { mask: "0xff" }), "0xff");
});
