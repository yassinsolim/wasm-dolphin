import assert from "node:assert/strict";
import test from "node:test";

import { lookupGameProfile, readGameId } from "../src/game-profiles.js";

function image(size, parts) {
  const bytes = new Uint8Array(size);
  for (const [offset, value] of parts) {
    bytes.set(typeof value === "string" ? new TextEncoder().encode(value) : value, offset);
  }
  return new Blob([bytes]);
}

// magic, big-endian hd sector count, log2(hd sector size), log2(wbfs sector size)
function wbfs(hdSectorShift, parts) {
  return image(0x10000, [
    [0, "WBFS"],
    [4, [0x00, 0x80, 0x00, 0x00, hdSectorShift, 21]],
    ...parts,
  ]);
}

test("WBFS discs are identified from the header copy in the second hd sector", async () => {
  const id = await readGameId(wbfs(9, [[0x200, "RMCE01"]]));
  assert.equal(id, "RMCE01");
  assert.equal(lookupGameProfile(id)?.renderer, "software");
});

test("WBFS header offset follows the declared hd sector size", async () => {
  const file = wbfs(12, [[0x200, "AAAAAA"], [0x1000, "SOUE01"]]);
  assert.equal(await readGameId(file), "SOUE01");
});

test("WBFS with an hd sector size outside the probed range has no id", async () => {
  // 41 would alias to 0x200 if the offset were computed with a 32-bit shift.
  for (const shift of [16, 41, 255]) {
    assert.equal(await readGameId(wbfs(shift, [[0x200, "RMCE01"]])), null, `shift ${shift}`);
  }
});

test("raw, RVZ and CISO discs keep their header offsets", async () => {
  assert.equal(await readGameId(image(0x40, [[0, "GALE01"]])), "GALE01");
  assert.equal(await readGameId(image(0x100, [[0, "RVZ\x01"], [0x58, "GWWE01"]])), "GWWE01");
  assert.equal(await readGameId(image(0x9000, [[0, "CISO"], [0x8000, "GMSE01"]])), "GMSE01");
});

test("truncated and unrecognised files have no id", async () => {
  assert.equal(await readGameId(image(0, [])), null);
  assert.equal(await readGameId(image(3, [[0, "RVZ"]])), null);
  assert.equal(await readGameId(image(4, [[0, "WBFS"]])), null);
  assert.equal(await readGameId(image(0x9000, [[0x200, "RMCE01"]])), null);
});
