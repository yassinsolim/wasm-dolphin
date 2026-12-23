import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const launcher = fileURLToPath(new URL("../tools/_run-jitsplit.mjs", import.meta.url));

test("the JIT-split launcher does not inherit block re-dispatch overrides", () => {
  const work = mkdtempSync(join(tmpdir(), "wasm-dolphin-jitsplit-"));
  try {
    // Run the real launcher next to a stand-in validator that reports its inputs.
    copyFileSync(launcher, join(work, "_run-jitsplit.mjs"));
    writeFileSync(
      join(work, "menu-progress-validate.mjs"),
      "const { DISABLE, REDISPATCH, FORCEJIT } = process.env;\n" +
        "console.log(JSON.stringify({ DISABLE, REDISPATCH, FORCEJIT, args: process.argv.slice(2) }));\n"
    );
    const result = spawnSync(process.execPath, [join(work, "_run-jitsplit.mjs")], {
      encoding: "utf8",
      env: { ...process.env, DISABLE: "32768", REDISPATCH: "0" },
      windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      FORCEJIT: "1",
      args: ["--out-dir", ".omx/menu-progress/jitsplit"],
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
