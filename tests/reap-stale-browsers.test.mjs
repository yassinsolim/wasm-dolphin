import assert from "node:assert/strict";
import test from "node:test";

import { selectStaleBrowsers } from "../tools/reap-stale-browsers.mjs";

const now = Date.UTC(2026, 11, 15, 12);
const minutesAgo = (minutes) => now - minutes * 60_000;

function chrome(overrides = {}) {
  return {
    pid: 100,
    parentPid: 50,
    startedAt: minutesAgo(120),
    name: "chrome.exe",
    commandLine: "chrome.exe --headless --user-data-dir=C:\\Temp\\playwright_profile",
    ...overrides,
  };
}

const pids = (processes) => selectStaleBrowsers(processes, now).map((entry) => entry.pid);

test("an old automation browser whose launcher is gone is stale", () => {
  assert.deepEqual(pids([chrome()]), [100]);
});

test("the browser of a harness that is still running is kept at any age", () => {
  const harness = { pid: 50, parentPid: 1, startedAt: minutesAgo(121), name: "node.exe", commandLine: "" };
  assert.deepEqual(pids([harness, chrome()]), []);
});

test("a younger process that reused the launcher's pid is not its parent", () => {
  const reused = { pid: 50, parentPid: 1, startedAt: minutesAgo(5), name: "notepad.exe", commandLine: "" };
  assert.deepEqual(pids([reused, chrome()]), [100]);
});

test("young, personal, child and non-Chrome processes are kept", () => {
  assert.deepEqual(pids([
    chrome({ pid: 1, startedAt: minutesAgo(10) }),
    chrome({ pid: 2, commandLine: "chrome.exe --remote-debugging-port=9222" }),
    chrome({ pid: 3, commandLine: "chrome.exe --type=renderer --headless" }),
    chrome({ pid: 4, name: "msedge.exe" }),
    chrome({ pid: 5, commandLine: null }),
  ]), []);
});
