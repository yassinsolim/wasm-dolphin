import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const coreSource = fileURLToPath(new URL("../core/native/dolphin_web_core.cpp", import.meta.url));
const harness = fileURLToPath(
  new URL("./native/dolphin-web-core-save-slot-main.cpp", import.meta.url)
);

// The native scaffold is plain C++, so its save slot can be checked with a host
// compiler. native-core.test.mjs covers the Emscripten build when there is one.
function findCompiler() {
  const candidates = process.env.CXX ? [process.env.CXX] : ["clang++", "g++"];
  return candidates.find((name) => spawnSync(name, ["--version"]).status === 0);
}

test("the native core's save slot is empty until saved and belongs to one disc", async (t) => {
  const compiler = findCompiler();
  if (!compiler) {
    t.skip("no host C++ compiler (set CXX to choose one)");
    return;
  }

  const dir = await mkdtemp(path.join(os.tmpdir(), "wasm-dolphin-native-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const discs = [path.join(dir, "a.iso"), path.join(dir, "b.iso")];
  for (const disc of discs) await writeFile(disc, new Uint8Array(0x80).fill(0x41));

  const program = path.join(dir, process.platform === "win32" ? "save-slot.exe" : "save-slot");
  const build = spawnSync(compiler, ["-std=c++20", coreSource, harness, "-o", program], {
    encoding: "utf8"
  });
  assert.equal(build.status, 0, build.stderr);

  const run = spawnSync(program, discs, { cwd: dir, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
});
