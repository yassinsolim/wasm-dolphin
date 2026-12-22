import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { fileRecord, verifyCoreAbiManifest } from "../tools/dolphin-provenance.mjs";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));

function withTemporary(run) {
  const directory = mkdtempSync(join(tmpdir(), "provenance-hashing-"));
  try {
    run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("lf-normalized hashing ignores line endings but not other bytes", () => {
  withTemporary((directory) => {
    const record = (name, bytes) => {
      writeFileSync(join(directory, name), Buffer.from(bytes));
      return fileRecord(name, directory, "lf-normalized");
    };
    const lf = record("lf", [0x61, 0x0a]);
    assert.equal(record("crlf", [0x61, 0x0d, 0x0a]).sha256, lf.sha256);
    // Neither byte is valid UTF-8 on its own; decoding would turn both into U+FFFD.
    const first = record("first", [0x80]);
    assert.equal(first.size, 1);
    assert.notEqual(first.sha256, record("second", [0x81]).sha256);
  });
});

test("a core ABI manifest without contract sources is rejected", () => {
  const original = JSON.parse(
    readFileSync(join(projectRoot, "provenance/dolphin-core-abi-v1.json"), "utf8")
  );
  withTemporary((directory) => {
    for (const contractSources of [undefined, []]) {
      const manifestPath = join(directory, "manifest.json");
      writeFileSync(manifestPath, JSON.stringify({
        ...original, contractSources, sourceOnlyExportsPendingRebuild: [],
      }));
      assert.throws(
        () => verifyCoreAbiManifest(projectRoot, manifestPath),
        /must list its contract sources/
      );
    }
  });
});
