// Cache-identity classification decides when the JIT cache must be thrown
// away. Each reset reason is a distinct operational condition (new build,
// legacy schema, corrupt metadata), and the classifier must name the RIGHT
// one or the diagnostics lie about why a machine recompiled. The happy path
// and legacy-schema rejections live in jit-cache-identity.test.mjs; this
// file pins every reason code individually.
import assert from "node:assert/strict";
import test from "node:test";

import {
  JIT_CACHE_ENTRY_KEY_SCHEMA,
  canonicalCoreFingerprint,
  classifyJitCacheIdentity,
} from "../src/jit-cache-identity.js";

const fp = canonicalCoreFingerprint("11".repeat(32));
const otherFp = canonicalCoreFingerprint("22".repeat(32));

function classify(metadata) {
  return classifyJitCacheIdentity({ ...metadata, currentFingerprint: fp });
}

test("a mismatched fingerprint reports fingerprint-mismatch, not a schema problem", () => {
  assert.deepEqual(
    classify({ storedFingerprint: otherFp, storedEntryKeySchema: JIT_CACHE_ENTRY_KEY_SCHEMA }),
    { reset: true, reason: "fingerprint-mismatch" }
  );
});

test("missing stored metadata reports missing-stored-fingerprint before the schema check", () => {
  assert.deepEqual(classify({}), { reset: true, reason: "missing-stored-fingerprint" });
  assert.deepEqual(
    classify({ storedEntryKeySchema: JIT_CACHE_ENTRY_KEY_SCHEMA }),
    { reset: true, reason: "missing-stored-fingerprint" }
  );
});

test("a stored schema from a newer or older cache reports entry-key-schema-mismatch", () => {
  assert.deepEqual(
    classify({ storedFingerprint: fp, storedEntryKeySchema: "wasm-block-sha256-v0" }),
    { reset: true, reason: "entry-key-schema-mismatch" }
  );
  assert.deepEqual(
    classify({ storedFingerprint: fp, storedEntryKeySchema: "" }),
    { reset: true, reason: "missing-entry-key-schema" }
  );
});

test("a missing current fingerprint is checked first, ahead of stored metadata", () => {
  assert.deepEqual(
    classifyJitCacheIdentity({}),
    { reset: true, reason: "missing-current-fingerprint" }
  );
  assert.deepEqual(
    classifyJitCacheIdentity({ storedFingerprint: otherFp, storedEntryKeySchema: "bogus" }),
    { reset: true, reason: "missing-current-fingerprint" }
  );
});

test("a mismatch is reported even when the stored schema is also wrong", () => {
  // order matters: the fingerprint comparison comes before the schema check
  assert.deepEqual(
    classify({ storedFingerprint: otherFp, storedEntryKeySchema: "wrong" }),
    { reset: true, reason: "fingerprint-mismatch" }
  );
});
