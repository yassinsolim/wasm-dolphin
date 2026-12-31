// Copyright 2026 wasm-dolphin contributors
// SPDX-License-Identifier: GPL-2.0-or-later

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { readSettingsFromSearch } from "../src/settings.js";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

const selects = {
  core: "settingCore",
  video: "settingVideo",
  cpu: "settingCpu",
  speed: "settingSpeed",
  present: "settingResolution",
  presenter: "settingPresenter",
  pacing: "settingPacing",
  oglproxy: "settingOglProxy",
  jittier: "settingJitTier",
  queue: "settingQueue",
  fastsw: "settingFastSw"
};

function optionValues(id) {
  const body = html.match(new RegExp(`<select id="${id}">([\\s\\S]*?)</select>`))?.[1];
  assert.ok(body, `missing <select id="${id}">`);
  return [...body.matchAll(/<option value="([^"]*)"/g)].map((match) => match[1]);
}

function tagWithId(id) {
  const tag = html.match(new RegExp(`<[a-z]+[^>]*\\bid="${id}"[^>]*>`))?.[0];
  assert.ok(tag, `missing #${id}`);
  return tag;
}

// A select shows blank for a value it has no option for, and Apply then
// silently replaces the setting from the URL with the default.
test("every value a settings URL can select has an option in the form", () => {
  const candidates = new Set([
    ...Array.from({ length: 17 }, (_, value) => String(value)),
    ...Object.values(selects).flatMap(optionValues)
  ]);

  for (const [key, id] of Object.entries(selects)) {
    const accepted = [...candidates].filter(
      (value) => readSettingsFromSearch(`?${key}=${value}`)[key] === value
    );
    assert.deepEqual(accepted.sort(), optionValues(id).sort(), key);
  }
});

test("the disc picker offers every disc format the core accepts", () => {
  const accept = tagWithId("romInput").match(/accept="([^"]*)"/)[1].split(",");
  for (const extension of [".iso", ".gcm", ".ciso", ".gcz", ".rvz", ".wia", ".wbfs"]) {
    assert.ok(accept.includes(extension), extension);
  }
});

// The visible label text is display:none at narrow widths and the glyph is
// aria-hidden, so the input has to carry its own name.
test("the disc picker keeps an accessible name when its label text is hidden", () => {
  assert.match(tagWithId("romInput"), /aria-label="[^"]+"/);
});

// aria-label is ignored on an element with no role.
test("labelled control clusters expose a group role", () => {
  for (const className of ["transport", "touch-controls"]) {
    const tag = html.match(new RegExp(`<div class="${className}"[^>]*>`))?.[0];
    assert.match(tag, /role="group"/, className);
    assert.match(tag, /aria-label="[^"]+"/, className);
  }
});
