// The settings display line is what the UI shows in the footer: every
// unrecognized renderer/CPU/core must fall back to the shipped defaults
// instead of leaking raw values. Existing tests cover the happy strings;
// these pin the unknown-value fallbacks and the jittier/forcejit matrix.
import assert from "node:assert/strict";
import test from "node:test";

import { describeSettings } from "../src/settings.js";

test("unknown renderer and CPU names fall back to the playable default labels", () => {
  assert.equal(
    describeSettings({ core: "upstream", video: "not-a-renderer", cpu: "dual", wasmjit: "1" }),
    "Upstream / Software / dual CPU / JIT on",
    "an unknown video value reads as software"
  );
  assert.equal(
    describeSettings({ core: "upstream", video: "software", cpu: "256-bit", wasmjit: "1" }),
    "Upstream / Software / dual CPU / JIT on",
    "a CPU value outside the enum normalizes to the dual default"
  );
  assert.equal(
    describeSettings({ core: "upstream", video: "software", cpu: "auto", wasmjit: "1" }),
    "Upstream / Software / Auto CPU / JIT on",
    "auto CPU gets its own label"
  );
  assert.equal(
    describeSettings({ core: "old-repo", video: "software", cpu: "dual", wasmjit: "1" }),
    "Upstream / Software / dual CPU / JIT on",
    "an unknown core reads as upstream"
  );
});

test("jittier is displayed only when forcejit has not forced a tier off", () => {
  assert.equal(
    describeSettings({ core: "upstream", video: "software", cpu: "single", wasmjit: "1", jittier: "exclusive" }),
    "Upstream / Software / single CPU / JIT on",
    "an unknown jittier reads as the guarded default, displayed as plain JIT on"
  );
  assert.equal(
    describeSettings({ core: "upstream", video: "ogl", cpu: "dual", wasmjit: "1", jittier: "mixed", forcejit: "1" }),
    "Upstream / OGL / dual CPU / JIT mixed",
    "OGL keeps the mixed tier when forcejit overrides the safe-off"
  );
  assert.equal(
    describeSettings({ core: "upstream", video: "ogl", cpu: "dual", wasmjit: "1", forcejit: "0" }),
    "Upstream / OGL / dual CPU / JIT OGL safe-off",
    "without forcejit, OGL safe-off beats any tier"
  );
  assert.equal(
    describeSettings({ core: "upstream", video: "software", cpu: "single", wasmjit: "0" }),
    "Upstream / Software / single CPU / JIT off",
    "an explicit JIT-off is displayed"
  );
});
