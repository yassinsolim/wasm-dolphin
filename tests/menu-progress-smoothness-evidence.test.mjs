import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../tools/menu-progress-validate.mjs", import.meta.url), "utf8");
const start = source.indexOf("function computeRenderingHealth(");
const end = source.indexOf("\nfunction computeSmoothnessSummary(");
assert.ok(start >= 0 && end > start);
const context = vm.createContext({});
vm.runInContext(source.slice(start, end), context);

function health(smoothness, samples) {
  const result = context.computeRenderingHealth(
    samples, new Set(), { averageGameSpeed: 100 }, smoothness, null, [], null, null
  );
  return Object.fromEntries(result.checks.map((check) => [check.name, check]));
}

const sample = (elapsedSeconds, presentationLifetimeFrameCount, presentationMaxIntervalMs = 17) =>
  ({ elapsedSeconds, presentationLifetimeFrameCount, presentationMaxIntervalMs });
const bootGap = {
  lifetimeFrameCount: 600, dropRatePercent: 0,
  lifetimeMaxIntervalMs: 3000, lifetimeMaxIntervalAtMs: 2000,
};

test("a run without timed frames does not pass the smoothness checks", () => {
  const checks = health({ lifetimeFrameCount: 0 }, [sample(6, 0)]);
  assert.equal(checks["drop-rate"].passed, false);
  assert.equal(checks["runtime-max-gap"].passed, false);
});

test("a boot gap does not hide a later stall that the samples show", () => {
  const frozen = health(bootGap, [sample(6, 300), sample(7, 360), sample(8, 360), sample(9, 360), sample(10, 420)]);
  assert.equal(frozen["runtime-max-gap"].value, 2000);
  assert.equal(frozen["runtime-max-gap"].passed, false);

  const windowed = health(bootGap, [sample(6, 300), sample(7, 330, 800), sample(8, 390)]);
  assert.equal(windowed["runtime-max-gap"].value, 800);
  assert.equal(windowed["runtime-max-gap"].passed, false);
});

test("a boot gap alone still passes", () => {
  const checks = health(bootGap, [sample(1, 0, 3000), sample(6, 300), sample(7, 360), sample(8, 420)]);
  assert.equal(checks["max-gap-boot"].value, 3000);
  assert.equal(checks["runtime-max-gap"].value, 17);
  assert.equal(checks["runtime-max-gap"].passed, true);
});
