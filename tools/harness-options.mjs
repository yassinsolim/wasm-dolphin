// Copyright 2026 wasm-dolphin contributors
// SPDX-License-Identifier: GPL-2.0-or-later

// Resolve one numeric harness setting: command line, then environment, then
// default. A bad value has to stop the run: NaN makes every `elapsed >= x` and
// `index <= n` comparison false, so the harness would sample nothing and still
// exit 0.
export function numericOption(
  name,
  { cli, env, fallback, min = -Infinity, above = -Infinity, integer = false }
) {
  const raw = cli !== undefined ? cli : env || fallback;
  const text = String(raw ?? "").trim();
  const value = text === "" ? Number.NaN : Number(text);
  if (!Number.isFinite(value) || value < min || value <= above ||
      (integer && !Number.isInteger(value))) {
    const kind = integer ? "an integer" : "a number";
    const bound = above > -Infinity ? ` above ${above}` : min > -Infinity ? ` of at least ${min}` : "";
    throw new Error(`Invalid ${name}: ${JSON.stringify(raw)}; expected ${kind}${bound}`);
  }
  return value;
}

// Option value that must be present, so `--duration` as the last argument is an
// error and not a silent fall back to the default.
export function optionValue(argv, index) {
  const value = argv[index + 1];
  if (value === undefined) throw new Error(`Missing value for ${argv[index]}`);
  return value;
}
