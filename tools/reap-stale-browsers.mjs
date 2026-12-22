// Reap Playwright-launched browsers orphaned by a previous run.
//
// Playwright's Chrome only exits cleanly if the harness reaches
// browser.close(). A run that is killed, times out, or throws early leaves the
// browser behind, and they accumulate. Eight leftovers were enough to make new
// runs fail with "Timed out waiting for Dolphin mount" -- which is a large part
// of this project's long-standing "flaky mount", alongside the JIT-cache status
// bug fixed separately.
//
// Sweeping at startup is self-healing: it does not matter how the previous run
// died. Signal handlers cannot do this reliably because browser.close() is
// async and the process may be SIGKILLed.
//
// Deliberately conservative. A browser is killed only when all of these hold:
//   - Its command line marks it as automation-launched (a Playwright profile,
//     --remote-debugging-pipe, or --headless). --remote-debugging-port alone is
//     not enough: that is how a developer attaches DevTools to their own Chrome.
//   - The process that launched it is gone. A boot-matrix over a whole library
//     keeps one browser open for hours, so age cannot tell a live sibling
//     harness from a leftover; a live parent can.
//   - It is older than MIN_AGE_MINUTES.

import { execFileSync } from "node:child_process";

const MIN_AGE_MINUTES = 30;
const AUTOMATION_COMMAND_LINE = /playwright|--remote-debugging-pipe|--headless/i;

// `processes` is every process on the machine as { pid, parentPid, startedAt,
// name, commandLine }, with startedAt in epoch milliseconds. Child processes of
// a browser (--type=renderer and friends) exit with it and are not selected.
export function selectStaleBrowsers(processes, now = Date.now()) {
  const byPid = new Map(processes.map((entry) => [entry.pid, entry]));
  const cutoff = now - MIN_AGE_MINUTES * 60_000;
  return processes.filter((entry) => {
    if (String(entry.name).toLowerCase() !== "chrome.exe") return false;
    const commandLine = entry.commandLine || "";
    if (!AUTOMATION_COMMAND_LINE.test(commandLine) || /\s--type=/.test(commandLine)) return false;
    if (!(entry.startedAt < cutoff)) return false;
    // Windows reuses process ids: a "parent" younger than the browser is an
    // unrelated process that took over the dead launcher's id.
    const parent = byPid.get(entry.parentPid);
    return !parent || parent.startedAt > entry.startedAt;
  });
}

function listProcesses() {
  const script = `
$ErrorActionPreference = 'Stop'
$rows = Get-CimInstance Win32_Process | Where-Object { $_.CreationDate } | ForEach-Object {
  [pscustomobject]@{
    pid = $_.ProcessId
    parentPid = $_.ParentProcessId
    startedAt = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()
    name = $_.Name
    commandLine = $(if ($_.Name -eq 'chrome.exe') { $_.CommandLine } else { '' })
  }
}
ConvertTo-Json -Compress -InputObject @($rows)
`.trim();
  return JSON.parse(execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], timeout: 30000 }
  ));
}

export function reapStaleBrowsers({ quiet = false } = {}) {
  if (process.platform !== "win32") return 0;
  try {
    let killed = 0;
    for (const { pid } of selectStaleBrowsers(listProcesses())) {
      try { process.kill(pid); killed += 1; } catch { /* already gone, or not ours */ }
    }
    if (killed && !quiet)
      console.log(`[reap] killed ${killed} orphaned automation browser(s) from a previous run`);
    return killed;
  } catch {
    return 0;  // best-effort only; never block a run on cleanup
  }
}
