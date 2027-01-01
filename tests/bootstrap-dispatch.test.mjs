// The bootstrap dispatcher that picks the synthetic WebGPU page or the app,
// and the page shell that drives it: status pills, HUD hiding, evidence
// hand-off. The diagnostics core itself is covered by
// wgpu-synthetic-diagnostics.test.mjs; this file covers the wiring around it.
import assert from "node:assert/strict";
import test from "node:test";

import {
  readWebGpuSyntheticRequest,
  runWebGpuSyntheticPage,
} from "../src/wgpu-synthetic-diagnostics.js";

// The page shell looks selectors up with the '#' prefix stripped.
function stubPageShell() {
  const toggles = [];
  const elements = {
    statusPill: { textContent: "", classList: { toggle: (...a) => toggles.push(a) } },
    coreLabel: { textContent: "" },
    gameTitle: { textContent: "" },
    mountNote: { textContent: "" },
    adapterStatus: { textContent: "" },
    screenHud: { hidden: false },
  };
  const documentRef = {
    querySelector: (selector) => elements[selector.replaceAll("#", "")] ?? null,
  };
  return { elements, toggles, documentRef };
}

test("mode aliases and provenance flags parse straight off the query string", () => {
  const request = readWebGpuSyntheticRequest("?wgpu-synthetic=Triangle&wgpu-export=1&diag-repo-dirty=true");
  assert.equal(request.mode, "static-triangle");
  assert.equal(request.autoExport, true);
  assert.equal(request.valid, true);
  assert.equal(request.provenance.repo.dirty, true);
  // absent provenance flags are "unknown", not false
  assert.equal(readWebGpuSyntheticRequest("?wgpu-synthetic=clear").provenance.repo.dirty, null);
});

test("an unknown mode is still routed so the page can report the failure", () => {
  const request = readWebGpuSyntheticRequest("?wgpu-synthetic=pixel-inspector");
  assert.equal(request.rawMode, "pixel-inspector");
  assert.equal(request.valid, false);
});

test("a failed run paints the status pill, adapter code, and marker, and hides the HUD", async () => {
  const { elements, toggles, documentRef } = stubPageShell();
  await runWebGpuSyntheticPage({
    request: readWebGpuSyntheticRequest("?wgpu-synthetic=clear"),
    documentRef,
    globalRef: { navigator: { gpu: null }, __exportWgpuSyntheticDiagnostics: () => {} },
  });
  assert.equal(elements.statusPill.textContent, "WGPU diagnostic fail");
  assert.deepEqual(toggles, [["error", true]], "the status pill flips to its error state");
  assert.equal(elements.adapterStatus.textContent, "CANVAS_UNAVAILABLE");
  assert.equal(elements.gameTitle.textContent, "WebGPU synthetic: clear");
  assert.match(
    elements.mountNote.textContent,
    /^WGPU_SYNTHETIC_CLASSIFIER:FAIL:CANVAS_UNAVAILABLE:context$/
  );
  assert.equal(elements.screenHud.hidden, true, "the game HUD gives way to the diagnostic");
});

test("auto-export drains the evidence bundle after a finished run", async () => {
  const downloaded = [];
  const documentRef = {
    querySelector: () => null,
    createElement: () => ({
      set href(value) {},
      set download(value) { downloaded.push(value); },
      click() {},
      remove() {},
    }),
    body: { appendChild() {} },
  };
  await runWebGpuSyntheticPage({
    request: readWebGpuSyntheticRequest("?wgpu-synthetic=clear&wgpu-export=1"),
    documentRef,
    globalRef: { navigator: { gpu: null } },
  });
  assert.equal(downloaded.length, 1);
  assert.match(downloaded[0], /evidence\.json$/, "the JSON evidence lands as a file");
});
