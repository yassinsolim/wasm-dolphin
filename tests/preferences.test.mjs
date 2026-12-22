import assert from "node:assert/strict";
import test from "node:test";

import { readStored, writeStored } from "../src/preferences.js";

function installStorage(descriptor) {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, ...descriptor });
}

test("preferences are stored, and fall back when site data is blocked", () => {
  const values = new Map();
  installStorage({
    value: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value)
    }
  });
  assert.equal(writeStored("key", "1"), true);
  assert.equal(readStored("key"), "1");

  installStorage({ get() { throw new DOMException("Access is denied", "SecurityError"); } });
  assert.equal(readStored("key"), null);
  assert.equal(writeStored("key", "1"), false);
});
