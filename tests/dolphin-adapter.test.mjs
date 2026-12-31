import assert from "node:assert/strict";
import test from "node:test";
import { DolphinCoreAdapter } from "../src/dolphin-adapter.js";

// The slice of Emscripten's MEMFS the adapter uses: unlink and mkdir throw as
// the real one does, and file contents stay referenced until they are unlinked.
function createFs() {
  const files = new Map();
  const directories = new Set();
  return {
    files,
    mkdir(path) {
      if (directories.has(path)) throw new Error("EEXIST");
      directories.add(path);
    },
    writeFile(path, data) {
      files.set(path, data);
    },
    unlink(path) {
      if (!files.delete(path)) throw new Error("ENOENT");
    }
  };
}

function createCore({ acceptDisc = () => true, saveResult = 1, loadResult = 1 } = {}) {
  const FS = createFs();
  const exports = {
    MountDisc: (path) => {
      assert.ok(FS.files.has(path), "the disc must exist while the core mounts it");
      return acceptDisc(path) ? 1 : 0;
    },
    FrameWidth: () => 640,
    FrameHeight: () => 480,
    SaveState: () => saveResult,
    LoadState: () => loadResult,
    GetGameId: () => "GALE01",
    GetGameTitle: () => "Melee"
  };
  return {
    FS,
    cwrap: (name) => exports[name] ?? (() => 0),
    ccall: (name, _returnType, _argTypes, args) => exports[name](...args)
  };
}

async function loadedAdapter(options) {
  const statuses = [];
  const module = createCore(options);
  const adapter = new DolphinCoreAdapter({ onStatus: (message) => statuses.push(message) });
  adapter.resolveCoreUrl = () => "http://localhost/cores/dolphin/dolphin.js";
  adapter.loadFactory = async () => async () => module;
  await adapter.load();
  return { adapter, files: module.FS.files, statuses };
}

const disc = (name, fill = 1) => new File([new Uint8Array(16).fill(fill)], name);

test("mounting another disc frees the previous one", async () => {
  const { adapter, files } = await loadedAdapter();

  await adapter.mountGame(disc("first.iso"));
  const mounted = await adapter.mountGame(disc("second.iso"));

  assert.equal(mounted.path, "/games/second.iso");
  assert.deepEqual([...files.keys()], ["/games/second.iso"]);
});

test("mounting the same file name again keeps the new contents", async () => {
  const { adapter, files } = await loadedAdapter();

  await adapter.mountGame(disc("game.iso", 1));
  await adapter.mountGame(disc("game.iso", 2));

  assert.deepEqual([...files.keys()], ["/games/game.iso"]);
  assert.equal(files.get("/games/game.iso")[0], 2);
});

test("a rejected disc is freed and leaves the mounted disc in place", async () => {
  const { adapter, files } = await loadedAdapter({
    acceptDisc: (path) => !path.includes("bad")
  });

  await adapter.mountGame(disc("good.iso"));
  await assert.rejects(adapter.mountGame(disc("bad.iso")), /rejected the selected disc/);
  assert.deepEqual([...files.keys()], ["/games/good.iso"]);

  await adapter.mountGame(disc("next.iso"));
  assert.deepEqual([...files.keys()], ["/games/next.iso"]);
});

test("a failed write reports its own error, not the cleanup's", async () => {
  const { adapter } = await loadedAdapter();
  adapter.module.FS.writeFile = () => {
    throw new Error("ENOSPC");
  };

  await assert.rejects(adapter.mountGame(disc("big.iso")), /ENOSPC/);
});

test("an unavailable slot is reported after the host's requested status", async () => {
  const { adapter, statuses } = await loadedAdapter({ saveResult: 0, loadResult: 0 });

  // Same order as core-host.js: call the adapter, then write the status.
  assert.equal(adapter.saveState(0), false);
  statuses.push("Save slot 0 requested");
  await Promise.resolve();
  assert.equal(adapter.loadState(0), false);
  statuses.push("Load slot 0 requested");
  await Promise.resolve();

  assert.deepEqual(statuses, [
    "Save slot 0 requested",
    "Save slot 0 unavailable",
    "Load slot 0 requested",
    "Load slot 0 unavailable"
  ]);
});

test("a successful save and load add no status", async () => {
  const { adapter, statuses } = await loadedAdapter();

  assert.equal(adapter.saveState(0), true);
  assert.equal(adapter.loadState(0), true);
  await Promise.resolve();
  assert.deepEqual(statuses, []);
});

test("a classic bundle that imports without exports is loaded through a script tag", async (t) => {
  const factory = async () => createCore();
  const injected = [];
  globalThis.window = { location: { href: "http://localhost/" } };
  globalThis.document = {
    createElement: () => ({}),
    head: {
      append(script) {
        injected.push(script.src);
        globalThis.window.createDolphinCore = factory;
        queueMicrotask(() => script.onload());
      }
    }
  };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });

  const coreUrl = "data:text/javascript,var createDolphinCore = () => {};";
  const adapter = new DolphinCoreAdapter({ coreUrl });

  assert.equal(await adapter.loadFactory(), factory);
  assert.equal(injected.length, 1);
});
