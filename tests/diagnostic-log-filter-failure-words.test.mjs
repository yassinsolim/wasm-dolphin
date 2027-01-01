// The droppable-log predicate has to be exact about WHY a line survives:
// a nonzero fail= counter, or any failure word outside that counter. A
// filter that is even slightly too wide hides the WebGPU errors it was
// installed to surface. The base accept/reject table lives in
// diagnostic-log-filter.test.mjs; this file pins the failure-word and
// restore-semantics edges.
import assert from "node:assert/strict";
import test from "node:test";

import {
  installWgpuDiagnosticLogFilter,
  isDroppableWgpuDiagnosticLog,
} from "../src/diagnostic-log-filter.js";

test("every known failure word survives the filter inside a droppable tag", () => {
  for (const line of [
    "[s28ah-ps] render err=1",
    "[s28ah-ps] an error occurred",
    "[s28ah-ps] fail=1",
    "[s28ah-ps] FAILED to map",
    "[s28ah-ps] FATAL: device gone",
    "[s28ah-ps] context lost",
    "[s28ah-ps] request rejected",
    "[s28ah-ps] throw during encode",
    "[s28ah-ps] VALIDATION error",
  ]) {
    assert.equal(isDroppableWgpuDiagnosticLog(line), false, `must keep: ${line}`);
  }
});

test("a fail= counter of zero makes otherwise-suspicious text droppable", () => {
  assert.equal(isDroppableWgpuDiagnosticLog("[webgpu-shader] ok=9 fail=0"), true);
  // but a second nonzero counter elsewhere flips the decision back
  assert.equal(isDroppableWgpuDiagnosticLog("[webgpu-shader] ok=9 fail=0 extra fail=2"), false);
});

test("unrelated words that merely contain a failure fragment are droppable", () => {
  // "error" as a substring of a larger word (e.g. "errorspace") must NOT trip
  // the failure signal, only a real word boundary does.
  assert.equal(isDroppableWgpuDiagnosticLog("[s28ah-ps] errorspace=4"), true);
});

test("non-string first arguments are never droppable", () => {
  assert.equal(isDroppableWgpuDiagnosticLog(42), false);
  assert.equal(isDroppableWgpuDiagnosticLog(null), false);
  assert.equal(isDroppableWgpuDiagnosticLog(undefined), false);
});

test("restore only unwraps when the console still holds this filter", () => {
  const fakeConsole = { log: () => {} };
  const filter = installWgpuDiagnosticLogFilter({ consoleObject: fakeConsole, enabled: true });
  const wrapped = fakeConsole.log;
  filter.restore();
  assert.notEqual(fakeConsole.log, wrapped, "the original console identity returns");
  // a second restore is a no-op, not a crash or a double-unwrap
  const before = fakeConsole.log;
  filter.restore();
  assert.equal(fakeConsole.log, before);
});

test("a disabled install wraps nothing and still answers snapshots", () => {
  const fakeConsole = { log: () => {} };
  const originalLog = fakeConsole.log;
  const filter = installWgpuDiagnosticLogFilter({ consoleObject: fakeConsole, enabled: false });
  assert.equal(fakeConsole.log, originalLog);
  assert.deepEqual(filter.snapshot(), {
    schema: "wasm-dolphin.wgpu-diagnostic-log-filter.v1",
    enabled: false,
    droppedCount: 0,
    droppedByTag: {},
  });
});

test("per-tag counts are reported sorted by tag name", () => {
  const forwarded = [];
  const fakeConsole = { log: (...args) => forwarded.push(args) };
  const filter = installWgpuDiagnosticLogFilter({ consoleObject: fakeConsole, enabled: true });
  fakeConsole.log("[webgpu-cmd-shader] x=1");
  fakeConsole.log("[s27-decode] chunks=2");
  fakeConsole.log("[webgpu-pcfg] y=2");
  assert.deepEqual(Object.keys(filter.snapshot().droppedByTag), [
    "s27-decode",
    "webgpu-cmd-shader",
    "webgpu-pcfg",
  ]);
});
