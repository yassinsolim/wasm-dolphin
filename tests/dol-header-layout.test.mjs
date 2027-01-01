// The DOL header is the first thing the core reads off a disc image. The
// base case (one text + one data section) lives in dol.test.mjs; this file
// covers the table walk itself: all seven text and eleven data slots, the
// zero-size filtering rule, bss metadata, and the load byte total.
import assert from "node:assert/strict";
import test from "node:test";

import { parseDolHeader } from "../src/dol.js";

function writeU32BE(bytes, offset, value) {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

// A full DOL header: all 7 text entries, all 11 data entries, bss, entry.
function fullDol({
  textCount = 0,
  dataCount = 0,
  textBase = 0x100,
  textAddress = 0x8000_3100,
  dataAddress = 0x8000_4000,
  dataSize = 0x10,
  bssAddress = 0x8000_5000,
  bssSize = 0,
  entryPoint = 0x8000_3100,
  textStride = 0x20,
} = {}) {
  const bytes = new Uint8Array(0x100);
  for (let index = 0; index < textCount; index += 1) {
    writeU32BE(bytes, 0x00 + index * 4, textBase + index * textStride); // fileOffset
    writeU32BE(bytes, 0x48 + index * 4, textAddress + index * 0x100); // address
    writeU32BE(bytes, 0x90 + index * 4, textStride); // size
  }
  for (let index = 0; index < dataCount; index += 1) {
    writeU32BE(bytes, 0x1c + index * 4, 0x400 + index * 8); // fileOffset
    writeU32BE(bytes, 0x64 + index * 4, dataAddress + index * 0x100); // address
    writeU32BE(bytes, 0xac + index * 4, dataSize); // size
  }
  writeU32BE(bytes, 0xd8, bssAddress);
  writeU32BE(bytes, 0xdc, bssSize);
  writeU32BE(bytes, 0xe0, entryPoint);
  return bytes;
}

test("every text slot is walked even when only the first few carry code", () => {
  const header = parseDolHeader(fullDol({ textCount: 2 }));
  assert.equal(header.textSections.length, 7, "the text table always reports all 7 slots");
  assert.deepEqual(
    header.textSections
      .slice(0, 2)
      .map((section) => [section.kind, section.index, section.fileOffset, section.address, section.size]),
    [
      ["text", 0, 0x100, 0x80003100, 0x20],
      ["text", 1, 0x120, 0x80003200, 0x20],
    ]
  );
});

test("data sections fill the eleven data slots without touching the text table", () => {
  const header = parseDolHeader(fullDol({ dataCount: 11 }));
  assert.equal(header.textSections.length, 7, "the table is reported whole, all-zero rows included");
  assert.equal(header.dataSections.length, 11);
  assert.equal(header.dataSections[10].index, 10);
  assert.equal(header.dataSections[10].fileOffset, 0x400 + 10 * 8);
  assert.equal(header.dataSections[10].address, 0x80004000 + 10 * 0x100);
});

test("zero-sized sections are dropped from the load list but stay in their tables", () => {
  const bytes = new Uint8Array(0x100);
  writeU32BE(bytes, 0x00, 0x100); // text[0]: present
  writeU32BE(bytes, 0x90, 0x40);
  writeU32BE(bytes, 0x04, 0x200); // text[1]: zero size, must not load
  writeU32BE(bytes, 0x94, 0x0);
  writeU32BE(bytes, 0x1c, 0x180); // data[0]: present
  writeU32BE(bytes, 0xac, 0x20);
  writeU32BE(bytes, 0x20, 0x1a0); // data[1]: zero size
  writeU32BE(bytes, 0xb0, 0x0);
  writeU32BE(bytes, 0xd8, 0x80005000);
  writeU32BE(bytes, 0xdc, 0x1000);
  writeU32BE(bytes, 0xe0, 0x80003100);

  const header = parseDolHeader(bytes);
  assert.equal(header.textSections.length, 7, "the text table keeps every row");
  assert.equal(header.dataSections.length, 11, "the data table keeps every row");
  assert.deepEqual(
    header.loadSections.map((section) => [section.kind, section.index, section.size]),
    [
      ["text", 0, 0x40],
      ["data", 0, 0x20],
    ],
    "only the non-empty sections make it into the load plan"
  );
  assert.equal(header.totalLoadBytes, 0x60);
});

test("bss is reported from its own slots and never loads as a section", () => {
  const header = parseDolHeader(fullDol({ bssAddress: 0x80006000, bssSize: 0x4000 }));
  assert.equal(header.bssAddress, 0x80006000);
  assert.equal(header.bssSize, 0x4000);
  assert.equal(header.loadSections.every((section) => section.address !== 0x80006000), true);
});

test("load bytes total every loaded section across kinds", () => {
  const bytes = fullDol({ textCount: 1, dataCount: 2, dataSize: 0x30 });
  // make data sizes distinct: overwrite the size slots for both data rows
  writeU32BE(bytes, 0xac, 0x30);
  writeU32BE(bytes, 0xb0, 0x50);
  const header = parseDolHeader(bytes);
  assert.equal(header.totalLoadBytes, 0x20 + 0x30 + 0x50, "text + data[0] + data[1]");
});

test("a DOL whose header is exactly the minimum size parses fine", () => {
  const bytes = fullDol({ textCount: 1 });
  assert.equal(bytes.byteLength, 0x100);
  const header = parseDolHeader(bytes);
  assert.equal(header.entryPoint, 0x80003100);
});

test("a byte past the minimum is not required but is tolerated", () => {
  const bytes = fullDol({ textCount: 1 });
  const padded = new Uint8Array(0x101);
  padded.set(bytes);
  const header = parseDolHeader(padded);
  assert.equal(header.loadSections.length, 1);
});
