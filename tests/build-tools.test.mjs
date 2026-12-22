// Copyright 2026 wasm-dolphin contributors
// SPDX-License-Identifier: GPL-2.0-or-later

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import * as correspondingSource from "../tools/build-corresponding-source.mjs";
import { compareCoreBuildInfo } from "../tools/compare-core-builds.mjs";
import { unexpectedDirtyPaths, writeCoreBuildInfo } from "../tools/core-build-info.mjs";
import * as toolchain from "../tools/wasm-toolchain.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const windowsOnly = process.platform === "win32" ? false : "Windows batch files only";

function temporaryDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), "wasm dolphin tools "));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function writeFiles(directory, files) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, name)), { recursive: true });
    writeFileSync(join(directory, name), content);
  }
}

test("the source archive is complete and leaves out git data and cargo output", (t) => {
  const directory = temporaryDirectory(t);
  writeFiles(join(directory, "repo"), {
    LICENSE: "license",
    "package.json": "{}",
    "core/upstream/shim.cpp": "shim",
    "patches/dolphin-wasm/0001.patch": "patch",
    "provenance/lock.json": "{}",
    "tools/build.mjs": "build",
    "tools/naga-spirv-wgsl/src/lib.rs": "rust",
    "tools/naga-spirv-wgsl/target/release/naga.lib": "output",
    "vendor/dolphin/.git/HEAD": "ref",
    "vendor/dolphin/Source/Core/Core.cpp": "core",
    "vendor/dolphin/Externals/target/kept.h": "kept",
    "vendor/dolphin/fonts/tuffy-\u{1F40C}.ttf": "font"
  });
  writeFiles(join(directory, "staging"), { "README.md": "manifest" });
  const archive = join(directory, "source.tar.gz");

  correspondingSource.writeSourceArchive({
    sourceRoot: join(directory, "repo"),
    stagingDir: join(directory, "staging"),
    archive
  });

  // tar escapes this name when listing, so look for it in the archive itself.
  assert.ok(gunzipSync(readFileSync(archive)).includes(Buffer.from("dolphin/fonts/tuffy-\u{1F40C}.ttf")));
  const listed = execFileSync("tar", ["-tzf", "source.tar.gz"], { cwd: directory, encoding: "utf8" })
    .split(/\r?\n/)
    .filter((name) => name && !name.endsWith("/") && !name.includes("dolphin/fonts/"))
    .sort();
  assert.deepEqual(listed, [
    "LICENSE",
    "README.md",
    "core/upstream/shim.cpp",
    "dolphin/Externals/target/kept.h",
    "dolphin/Source/Core/Core.cpp",
    "package.json",
    "patches/dolphin-wasm/0001.patch",
    "provenance/lock.json",
    "tools/build.mjs",
    "tools/naga-spirv-wgsl/src/lib.rs"
  ]);
});

test("build evidence missing from both sides is not reproducible", () => {
  assert.equal(compareCoreBuildInfo({}, {}).reproducible, false);
});

test("a type change makes the tree dirty", () => {
  assert.deepEqual(unexpectedDirtyPaths("T src/app.js\n T src/input.js"), ["src/app.js", "src/input.js"]);
});

test("a build without git evidence does not claim a clean tree", (t) => {
  const directory = temporaryDirectory(t);
  writeFiles(directory, {
    "wasm-dolphin-configure.json": JSON.stringify({ buildDir: directory, outputDir: directory }),
    "CMakeCache.txt": "",
    "dolphin-core-upstream.js": "",
    "dolphin-core-upstream.wasm": Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])
  });
  const outputPath = join(directory, "build.json");
  const gitDir = process.env.GIT_DIR;
  process.env.GIT_DIR = join(directory, "missing.git");
  try {
    writeCoreBuildInfo({ buildDir: directory, outputPath });
  } finally {
    if (gitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = gitDir;
  }
  const { repository } = JSON.parse(readFileSync(outputPath, "utf8"));
  assert.equal(repository.status, null);
  assert.equal(repository.cleanTree, false);
});

test("batch tools run from a path with spaces", { skip: windowsOnly }, (t) => {
  const directory = temporaryDirectory(t);
  writeFiles(directory, { "tool.bat": "@echo [%~1] [%~2]\r\n" });
  assert.equal(toolchain.runVersion(join(directory, "tool.bat"), ["--version", "two words"]), "[--version] [two words]");
});

test("emcc.bat on PATH is found by check-deps and build-native-core", { skip: windowsOnly }, (t) => {
  const directory = temporaryDirectory(t);
  writeFiles(directory, { "bin/emcc.bat": "@echo fake emcc %~1\r\n" });
  const env = { ...process.env, USERPROFILE: directory };
  delete env.EMCC;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH");
  env[pathKey] = [join(directory, "bin"), env[pathKey]].join(delimiter);
  const run = (tool) => spawnSync(process.execPath, [join(root, "tools", tool)], { cwd: directory, env, encoding: "utf8" });

  assert.match(run("check-deps.mjs").stdout, /^ok {3}emcc: fake emcc --version/m);
  const build = run("build-native-core.mjs");
  assert.equal(build.status, 0, build.stderr);
  assert.match(build.stdout, /fake emcc .*dolphin_web_core\.cpp/);
});
