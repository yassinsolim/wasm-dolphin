import assert from "node:assert/strict";
import test from "node:test";

import { buildPlayablePresetHref, buildSettingsHref, readSettingsFromSearch } from "../src/settings.js";

function apply(search, changes = {}) {
  const href = `http://localhost/${search}`;
  const settings = { ...readSettingsFromSearch(new URL(href).search), ...changes };
  return new URL(buildSettingsHref(href, settings)).searchParams;
}

test("the panel reads every spelling that the host accepts", () => {
  assert.equal(readSettingsFromSearch("?video=webgpu-real").video, "wgpu");
  assert.equal(readSettingsFromSearch("?video=webgpu2").video, "wgpu");
  assert.equal(readSettingsFromSearch("?speed=0").speed, "unlimited");
  assert.equal(readSettingsFromSearch("?present=0.5").present, "half");
  assert.equal(readSettingsFromSearch("?oglproxy=compat").oglproxy, "proxy");
});

test("Apply keeps an explicit software renderer so a game profile cannot replace it", () => {
  assert.equal(apply("?video=software").get("video"), "software");
  assert.equal(apply("?video=wgpu", { video: "software" }).get("video"), "software");
  assert.equal(apply("").has("video"), false);
});

test("Apply writes the pacing and JIT choices whose host default differs", () => {
  assert.equal(apply("?video=wgpu&pacing=tick").get("pacing"), "tick");
  assert.equal(apply("?video=wgpu&pacing=smooth", { pacing: "tick" }).get("pacing"), "tick");
  assert.equal(apply("?video=ogl&wasmjit=1").get("wasmjit"), "1");
  assert.equal(apply("?video=ogl&wasmjit=0", { wasmjit: "1" }).get("wasmjit"), "1");
  assert.equal(apply("?pacing=tick").has("pacing"), false);
  assert.equal(apply("?wasmjit=1").has("wasmjit"), false);
});

test("the playable preset link carries no renderer choice over", () => {
  const params = new URL(buildPlayablePresetHref(
    "http://localhost/?video=ogl&pacing=smooth&wasmjit=0"
  )).searchParams;
  for (const key of ["video", "pacing", "wasmjit"]) assert.equal(params.has(key), false, key);
});
