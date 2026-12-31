import { spawn } from "node:child_process";
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { pipeline } from "node:stream";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const shouldOpen = args.includes("--open");
const portArgument = args.find((argument) => /^\d+$/.test(argument));
const root = resolve(process.cwd());
const preferredPort = Number(process.env.PORT || portArgument || 8080);
const host = process.env.HOST || "127.0.0.1";

const mimeTypes = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".wasm", "application/wasm"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"]
]);

// Returns null for anything that is not a readable file under the root,
// including request targets that are not a valid URL (`//`, `/%E0%A4%A`).
function resolveRequestPath(url) {
  try {
    const parsed = new URL(url, "http://localhost");
    const pathname = decodeURIComponent(parsed.pathname);
    const normalized = normalize(pathname).replace(/^(\.\.[/\\])+/, "");
    const candidate = resolve(join(root, normalized));

    if (!candidate.startsWith(root)) {
      return null;
    }

    const filePath = statSync(candidate).isDirectory() ? join(candidate, "index.html") : candidate;
    return statSync(filePath).isFile() ? filePath : null;
  } catch {
    return null;
  }
}

const server = createServer((request, response) => {
  const filePath = resolveRequestPath(request.url || "/");

  if (!filePath) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }

  const contentType = mimeTypes.get(extname(filePath)) ?? "application/octet-stream";
  response.writeHead(200, {
    "content-type": contentType,
    "cache-control": "no-store",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-embedder-policy": "require-corp"
  });
  // pipeline() closes the file when the client disconnects and keeps a read
  // error on one response from taking the whole server down.
  pipeline(createReadStream(filePath), response, () => {});
});

// Open the page in the user's browser. Best effort by design: a failure here
// must not take the server down, because the printed URL still works.
function openInBrowser(url) {
  const command =
    process.platform === "win32"
      ? { file: "cmd", args: ["/c", "start", "", url] }
      : process.platform === "darwin"
        ? { file: "open", args: [url] }
        : { file: "xdg-open", args: [url] };

  try {
    const child = spawn(command.file, command.args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // No launcher available; the URL above is the fallback.
  }
}

function listen(port) {
  const onError = (error) => {
    server.off("listening", onListening);
    // Windows reports a reserved or exclusively bound port as EACCES.
    if (error.code === "EADDRINUSE" || (process.platform === "win32" && error.code === "EACCES")) {
      listen(port + 1);
      return;
    }
    throw error;
  };
  const onListening = () => {
    server.off("error", onError);
    const address = server.address();
    const url = `http://${host}:${address.port}/`;
    console.log(`wasm-dolphin running at ${url}`);
    console.log("Open it in Chrome, then drag a disc image onto the page.");
    if (shouldOpen) {
      openInBrowser(url);
    }
  };

  server.once("error", onError);
  server.once("listening", onListening);
  server.listen(port, host);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  listen(preferredPort);
}

export { server, listen };
