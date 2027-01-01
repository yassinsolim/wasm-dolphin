// The host accepts more spellings of every settings choice than the panel
// offers; normalizeVideo/Speed/PresentationScale/Presenter/OglProxy map them
// onto the canonical value before Apply would otherwise silently reset them.
// These exercise each alias table through the public readSettingsFromSearch.
import assert from "node:assert/strict";
import test from "node:test";

import { readSettingsFromSearch } from "../src/settings.js";

function settingsFor(search) {
  return readSettingsFromSearch(search);
}

test("video aliases webgpu-real and webgpu2 map onto wgpu", () => {
  assert.equal(settingsFor("?video=webgpu-real").video, "wgpu");
  assert.equal(settingsFor("?video=webgpu2").video, "wgpu");
});

test("speed accepts 0 and the word unlimited as unlimited", () => {
  assert.equal(settingsFor("?speed=0").speed, "unlimited");
  assert.equal(settingsFor("?speed=unlimited").speed, "unlimited");
  assert.equal(settingsFor("?speed=2").speed, "1", "2 is not a legal speed choice");
});

test("presentation scale accepts half under three spellings and 0.75 under four", () => {
  assert.equal(settingsFor("?present=half").present, "half");
  assert.equal(settingsFor("?present=0.5").present, "half");
  assert.equal(settingsFor("?present=0.75").present, "0.75");
  assert.equal(settingsFor("?present=.75").present, "0.75");
  assert.equal(settingsFor("?present=0.750").present, "0.75");
  // anything else snaps back to full
  assert.equal(settingsFor("?present=third").present, "full");
});

test("presenter wgpu and canvas map onto their canonical engines", () => {
  assert.equal(settingsFor("?presenter=wgpu").presenter, "webgpu");
  assert.equal(settingsFor("?presenter=canvas").presenter, "2d");
});

test("oglproxy direct, offscreen, bridge, and compat map onto their modes", () => {
  assert.equal(settingsFor("?oglproxy=direct").oglproxy, "worker");
  assert.equal(settingsFor("?oglproxy=offscreen").oglproxy, "worker");
  assert.equal(settingsFor("?oglproxy=bridge").oglproxy, "readback");
  assert.equal(settingsFor("?oglproxy=compat").oglproxy, "proxy");
});

test("unknown spellings reset to that setting's default instead of erroring", () => {
  const normalized = settingsFor("?video=vulkan&presenter=directx&oglproxy=nvidia");
  assert.equal(normalized.video, "software");
  assert.equal(normalized.presenter, "webgpu");
  assert.equal(normalized.oglproxy, "worker");
});
