// localStorage access that cannot throw. Reading or writing it raises when site
// data is blocked, and writing raises when the origin is over quota; neither may
// stop the page from loading or a control from working.

export function readStored(key) {
  try {
    return globalThis.localStorage.getItem(key);
  } catch {
    return null;
  }
}

// Returns whether the value was stored, for callers that report the failure.
export function writeStored(key, value) {
  try {
    globalThis.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
