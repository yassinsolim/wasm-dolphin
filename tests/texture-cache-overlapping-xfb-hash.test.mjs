// Copyright 2026 wasm-dolphin contributors
// SPDX-License-Identifier: GPL-2.0-or-later

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = join(root, "vendor/dolphin/Source/Core/VideoCommon/TextureCacheBase.cpp");
const compiler = process.env.CXX || (process.platform === "win32"
  ? join(process.env.USERPROFILE ?? "", "emsdk/upstream/bin/clang++.exe")
  : "clang++");
const skip = !existsSync(sourcePath)
  ? "patched Dolphin vendor sources are unavailable"
  : spawnSync(compiler, ["--version"]).status !== 0
    ? "native clang++/CXX toolchain is unavailable"
    : false;

function extractFunction(text, signature) {
  const start = text.indexOf(signature);
  assert.notEqual(start, -1, signature);
  let depth = 1;
  let end = text.indexOf("{", start) + 1;
  for (; depth > 0 && end < text.length; ++end) {
    if (text[end] === "{") ++depth;
    else if (text[end] === "}") --depth;
  }
  assert.equal(depth, 0, signature);
  return text.slice(start, end);
}

// Only the collaborators are stubbed. FlushEFBCopy is compiled from the vendor
// source. The hash covers the entry's own byte range, as Dolphin's does, so two
// copies of different heights at one address never share a hash.
const harness = (flush) => String.raw`
#include <cstdint>
#include <cstdio>
#include <iterator>
#include <map>
#include <memory>
#include <utility>
#include <vector>
using u8 = std::uint8_t; using u32 = std::uint32_t; using u64 = std::uint64_t;
static std::vector<u8> g_ram(4096);
struct Memory { u8* GetPointerForRange(u32 addr, u32) { return g_ram.data() + addr; } };
namespace Core { struct System {
  Memory memory;
  static System& GetInstance() { static System system; return system; }
  Memory& GetMemory() { return memory; }
}; }
struct Staging {};
struct TCacheEntry {
  u32 addr = 0, size_in_bytes = 0, memory_stride = 16;
  u32 pending_efb_copy_width = 8, pending_efb_copy_height = 0;
  std::unique_ptr<Staging> pending_efb_copy;
  bool invalidated = false, is_xfb_copy = true, may_have_overlapping_textures = false;
  u64 base_hash = 0, hash = 0;
  void SetHashes(u64 base, u64 full) { base_hash = base; hash = full; }
  u64 CalculateHash() const {
    u64 value = 14695981039346656037ull ^ size_in_bytes;
    for (u32 i = 0; i < size_in_bytes; ++i) value = (value ^ g_ram[addr + i]) * 1099511628211ull;
    return value;
  }
  bool OverlapsMemoryRange(u32 start, u32 size) const {
    return addr < start + size && start < addr + size_in_bytes;
  }
};
using Entries = std::multimap<u32, std::shared_ptr<TCacheEntry>>;
class TextureCacheBase {
public:
  Entries entries;
  std::pair<Entries::iterator, Entries::iterator> FindOverlappingTextures(u32, u32) {
    return {entries.begin(), entries.end()};
  }
  void WriteEFBCopyToRAM(u8* dst, u32, u32 height, u32 stride, std::unique_ptr<Staging>) {
    for (u32 i = 0; i < height * stride; ++i) dst[i] = u8(i * 7 + 3);
  }
  void FlushEFBCopy(TCacheEntry* entry);
};
${flush}

std::shared_ptr<TCacheEntry> Add(TextureCacheBase& cache, u32 addr, u32 rows, bool overlapped) {
  auto entry = std::make_shared<TCacheEntry>();
  entry->addr = addr;
  entry->pending_efb_copy_height = rows;
  entry->size_in_bytes = rows * entry->memory_stride;
  entry->may_have_overlapping_textures = overlapped;
  const u64 hash = entry->CalculateHash();
  entry->SetHashes(hash, hash);
  cache.entries.emplace(addr, entry);
  return entry;
}

int main() {
  TextureCacheBase cache;
  const auto older = Add(cache, 0, 32, true);
  const auto unrelated = Add(cache, 2048, 32, true);
  const u64 unrelated_hash = unrelated->hash;
  const auto fresh = Add(cache, 0, 24, false);
  cache.FlushEFBCopy(fresh.get());
  if (fresh->hash != fresh->CalculateHash() || fresh->base_hash != fresh->hash) {
    std::fputs("flushed copy carries another entry's hash\n", stderr);
    return 42;
  }
  if (older->hash != older->CalculateHash()) {
    std::fputs("overlapping copy was not rehashed\n", stderr);
    return 43;
  }
  return unrelated->hash == unrelated_hash ? 0 : 44;
}
`;

test("flushing a deferred XFB copy rehashes the copies it overlaps, not itself", { skip }, () => {
  const directory = mkdtempSync(join(tmpdir(), "xfb-overlap-hash-"));
  try {
    const cpp = join(directory, "main.cpp");
    const executable = join(directory, process.platform === "win32" ? "main.exe" : "main");
    const source = readFileSync(sourcePath, "utf8");
    writeFileSync(cpp, harness(extractFunction(source, "void TextureCacheBase::FlushEFBCopy(")));
    const compiled = spawnSync(compiler, ["-std=c++20", "-O1", cpp, "-o", executable],
      { encoding: "utf8" });
    assert.equal(compiled.status, 0, compiled.stderr || compiled.stdout);
    const run = spawnSync(executable, [], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr || run.stdout);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
