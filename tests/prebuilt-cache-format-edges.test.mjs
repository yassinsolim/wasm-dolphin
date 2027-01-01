// The prebuilt JIT cache is a flat binary blob. Its parser must fail closed
// on every malformed input (truncation, trailing bytes, wrong schema, wrong
// magic) and survive a non-zero offset view of the buffer it is handed.
// Round-trip coverage lives in jit-cache-identity.test.mjs; this file drills
// the malformed-input and aliasing edges of the format itself.
import assert from "node:assert/strict";
import test from "node:test";

import {
  PREBUILT_CACHE_MAGIC,
  decodePrebuiltCache,
  encodePrebuiltCache,
} from "../src/prebuilt-jit-cache-format.js";
import { JIT_CACHE_ENTRY_KEY_SCHEMA } from "../src/jit-cache-identity.js";

const KEY = `${JIT_CACHE_ENTRY_KEY_SCHEMA}:${"aa".repeat(32)}`;

function oneEntryBlob() {
  return encodePrebuiltCache({
    fingerprint: "dolphin-core-sha256-v1:1234",
    entryKeySchema: JIT_CACHE_ENTRY_KEY_SCHEMA,
    entries: new Map([[KEY, new Uint8Array([1, 2, 3, 4])]]),
  });
}

test("every truncation point past the header is rejected, not misread", () => {
  const blob = oneEntryBlob();
  // header alone parses; cutting inside the hash length or payload must throw
  for (const cut of [blob.byteLength - 1, blob.byteLength - 2, blob.byteLength - 5]) {
    assert.throws(() => decodePrebuiltCache(blob.subarray(0, cut)), /truncated|too small/i);
  }
});

test("a trailing byte is an error so a corrupted append cannot hide", () => {
  const blob = oneEntryBlob();
  const extended = new Uint8Array(blob.byteLength + 1);
  extended.set(blob);
  extended[blob.byteLength] = 0;
  assert.throws(() => decodePrebuiltCache(extended), /trailing/);
});

test("the parser accepts views with a non-zero byteOffset into a bigger buffer", () => {
  const blob = oneEntryBlob();
  const backing = new Uint8Array(16 + blob.byteLength);
  backing.set(blob, 16);
  const view = backing.subarray(16);
  const decoded = decodePrebuiltCache(view);
  assert.deepEqual([...decoded.entries[0].bytes], [1, 2, 3, 4]);
  assert.equal(decoded.entries[0].hash, KEY);
});

test("decoded payloads are copies: mutating them leaves the source blob intact", () => {
  const blob = oneEntryBlob();
  const decoded = decodePrebuiltCache(blob);
  decoded.entries[0].bytes[0] = 0xff;
  assert.equal(blob[blob.byteLength - 4], 1, "the original payload bytes are untouched");
});

test("a schema string that merely contains the real one is still rejected", () => {
  const blob = oneEntryBlob();
  // flip one byte inside the schema bytes, which sit after the fingerprint
  const tampered = blob.slice();
  const fingerprintLen = new DataView(tampered.buffer).getUint32(12, true);
  const schemaOffset = 16 + fingerprintLen + 4;
  tampered[schemaOffset] = "X".charCodeAt(0);
  assert.throws(() => decodePrebuiltCache(tampered), /entry key schema/);
});

test("magic is checked before anything else, including tiny buffers", () => {
  assert.throws(() => decodePrebuiltCache(new Uint8Array(8)), /too small/);
  const wrongMagic = oneEntryBlob();
  wrongMagic[0] = 0x58;
  assert.throws(() => decodePrebuiltCache(wrongMagic), /magic/);
  assert.equal(new TextDecoder().decode(PREBUILT_CACHE_MAGIC), "DOLPCACH");
});

test("an empty entry map encodes and decodes to a header-only blob", () => {
  const blob = encodePrebuiltCache({
    fingerprint: "dolphin-core-sha256-v1:ff",
    entryKeySchema: JIT_CACHE_ENTRY_KEY_SCHEMA,
    entries: new Map(),
  });
  const decoded = decodePrebuiltCache(blob);
  assert.deepEqual(decoded, {
    fingerprint: "dolphin-core-sha256-v1:ff",
    entryKeySchema: JIT_CACHE_ENTRY_KEY_SCHEMA,
    entries: [],
  });
});
