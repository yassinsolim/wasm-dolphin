import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { numericOption, optionValue } from "../tools/harness-options.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

test("numeric options resolve command line, then environment, then default", () => {
  assert.equal(numericOption("x", { cli: "3", env: "4", fallback: 5 }), 3);
  assert.equal(numericOption("x", { env: "4", fallback: 5 }), 4);
  assert.equal(numericOption("x", { env: "", fallback: 5 }), 5);
  assert.equal(numericOption("x", { cli: "0", fallback: 5, min: 0 }), 0);
});

test("numeric options reject values that would disable the sample loop", () => {
  for (const cli of ["abc", "", "NaN", "Infinity", "10s"]) {
    assert.throws(() => numericOption("x", { cli, fallback: 5 }), /Invalid x/, JSON.stringify(cli));
  }
  assert.throws(() => numericOption("x", { cli: "0", fallback: 5, above: 0 }), /above 0/);
  assert.throws(() => numericOption("x", { cli: "-1", fallback: 5, min: 0 }), /at least 0/);
  assert.throws(() => numericOption("x", { cli: "1.5", fallback: 5, integer: true }), /an integer/);
});

test("an option without its value is an error", () => {
  assert.equal(optionValue(["--duration", "10"], 0), "10");
  assert.throws(() => optionValue(["--duration"], 0), /Missing value for --duration/);
});

// Both scripts reject these before they load Playwright, so no browser starts.
for (const script of ["menu-progress-validate.mjs", "boot-matrix.mjs"]) {
  for (const [args, message] of [
    [["--duration", "abc"], /Invalid --duration\/DURATION/],
    [["--duration"], /Missing value for --duration/],
  ]) {
    test(`${script} ${args.join(" ")} fails instead of sampling nothing`, () => {
      const result = spawnSync(process.execPath, [`tools/${script}`, ...args], {
        cwd: root,
        encoding: "utf8",
      });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, message);
    });
  }
}
