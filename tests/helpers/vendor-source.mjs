// Copyright 2026 wasm-dolphin contributors
// SPDX-License-Identifier: GPL-2.0-or-later

import { existsSync } from "node:fs";

// `vendor/dolphin` is generated, not tracked, so a fresh clone does not have
// it. Tests that read the patched native source pass this as their `skip`
// option. Only a wholly absent checkout skips: with a checkout present, a
// missing or unpatched file still fails the test.
export const vendorSkip = existsSync(new URL("../../vendor/dolphin/Source/Core/", import.meta.url))
  ? false
  : "vendor/dolphin is absent; run `npm run fetch:dolphin` and `npm run patch:upstream` first";
