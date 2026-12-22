// Copyright 2026 wasm-dolphin contributors
// SPDX-License-Identifier: GPL-2.0-or-later

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const serveScript = fileURLToPath(new URL("../tools/serve.mjs", import.meta.url));

async function startServer(t, port) {
  const root = mkdtempSync(join(tmpdir(), "wasm-dolphin-serve-"));
  writeFileSync(join(root, "index.html"), "home");
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "assets", "core.wasm"), "wasm");

  const child = spawn(process.execPath, [serveScript], {
    cwd: root,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const exited = once(child, "exit");
  t.after(async () => {
    child.kill();
    await exited;
    rmSync(root, { recursive: true, force: true });
  });

  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  while (!output.includes("Open it in Chrome")) {
    await Promise.race([
      once(child.stdout, "data"),
      exited.then(() => { throw new Error(`server exited before listening:\n${output}`); })
    ]);
  }
  return {
    output: () => output,
    port: Number(output.match(/running at http:\/\/127\.0\.0\.1:(\d+)\//)[1])
  };
}

// fetch() normalizes the target, so send the raw path the way a hostile or
// mistyped address reaches the server.
function get(port, path) {
  return new Promise((resolve, reject) => {
    request({ agent: false, host: "127.0.0.1", path, port }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => resolve({ body, headers: response.headers, status: response.statusCode }));
      response.on("error", reject);
    }).on("error", reject).end();
  });
}

test("requests that name no file get a 404 and leave the server running", async (t) => {
  const { port } = await startServer(t, 0);

  for (const path of ["/%E0%A4%A", "//", "/assets/", "/missing.js"]) {
    assert.equal((await get(port, path)).status, 404, path);
  }

  const home = await get(port, "/");
  assert.equal(home.status, 200);
  assert.equal(home.body, "home");
  const core = await get(port, "/assets/core.wasm");
  assert.equal(core.body, "wasm");
  assert.equal(core.headers["content-type"], "application/wasm");
  assert.equal(core.headers["cross-origin-embedder-policy"], "require-corp");
});

test("a busy port moves to a free one and announces the address once", async (t) => {
  const blocker = createServer().listen(0, "127.0.0.1");
  await once(blocker, "listening");
  t.after(() => blocker.close());
  const busyPort = blocker.address().port;

  const server = await startServer(t, busyPort);
  assert.ok(server.port > busyPort);
  // A completed request guarantees every startup line has been written.
  assert.equal((await get(server.port, "/")).status, 200);
  assert.equal(server.output().match(/running at/g).length, 1);
});
