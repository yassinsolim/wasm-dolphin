# Hardware WebGPU: green XFB fix and skipped XFB decode (2026-12-22)

Two changes from commit `231a04b`, measured on Paper Mario: The Thousand-Year
Door (PAL, G8MP01):

- **Patch 0068** corrects which texture cache entry gets the new hash when a
  deferred XFB copy is flushed.
- **Patch 0069** stops decoding guest XFB memory once the WebGPU command ring
  owns the canvas.

## Result

| | base | fix (0068) | final (0068 + 0069) |
| --- | ---: | ---: | ---: |
| Runs | 8 | 8 | 8 |
| Runs with a solid green picture | **8** | **0** | **0** |
| Green screenshots | 26 of 56 | 0 of 56 | 0 of 56 |
| XFB decode, median of run medians | 1.2 ms | 1.2 ms | **0 ms** |
| XFB decode, worst sample | 4.5 ms | 4.7 ms | **0 ms** |
| Core FPS, mean ± SD | 23.22 ± 3.64 | 25.66 ± 2.08 | 25.76 ± 2.60 |
| Core FPS, range | 18.46–27.50 | 21.33–27.60 | 20.89–28.80 |

The green screen is fixed and the decode is gone. **No FPS gain is shown.**

## Core FPS by round

| Round | base | fix | final | base → final | fix → final |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 18.464 | 21.334 | 26.586 | +43.99% | +24.62% |
| 1 | 20.850 | 25.383 | 24.958 | +19.70% | −1.67% |
| 2 | 21.314 | 24.692 | 20.890 | −1.99% | −15.40% |
| 3 | 19.190 | 27.302 | 23.817 | +24.11% | −12.76% |
| 4 | 25.591 | 27.549 | 27.757 | +8.46% | +0.76% |
| 5 | 27.496 | 27.602 | 27.995 | +1.81% | +1.42% |
| 6 | 26.074 | 26.280 | 25.315 | −2.91% | −3.67% |
| 7 | 26.798 | 25.170 | 28.801 | +7.47% | +14.43% |

| Paired change | Mean | SD | SE | Median | 95% CI (t, n = 8) |
| --- | ---: | ---: | ---: | ---: | ---: |
| base → final | +12.58% | 15.95 | 5.64 | +7.97% | −0.42% to +25.59% |
| base → fix | +12.27% | 15.33 | 5.42 | +11.60% | −0.23% to +24.77% |
| fix → final | +0.96% | 13.23 | 4.68 | −0.46% | −9.82% to +11.75% |

Both comparisons against base include zero, and most of their mean comes from
rounds 0–3, when base was slowest. In rounds 4–7 base → final averages +3.71%.
The decode skip saves about 1.2 ms per frame, roughly 3% of a 39 ms frame at
25.7 FPS, which is smaller than this test can resolve.

## Setup

- Intel Core i9-14900KF, 48 GB RAM, NVIDIA GeForce RTX 5080 (driver
  32.0.16.2147), Windows 11 26H2 build 26300.
- Headed Chrome 159.0.8154.113. `requestAdapter()` reports `nvidia` /
  `blackwell`, not a fallback adapter.
- Node and Chrome were pinned to logical processors 0–15 (affinity `0xFFFF`,
  the P-cores).
- Page and worker from commit `120e68b`, served by `node tools/serve.mjs` on
  port 8092. Only the core differed between arms.
- Each run used a new browser process. Arm order rotated each round. 24 runs,
  none discarded.
- Core FPS is emulated frames divided by wall time from 15 s to 60 s after mount.
- A screenshot counts as green when over 80% of its pixels are within 8 of
  `rgb(0, 135, 0)`. Every other screenshot measured 0.0%.

| Arm | Source | Core SHA-256 |
| --- | --- | --- |
| base | without 0068 and 0069 | `6576db6d115fd74751a68269fbb38a33bb6c6d2e1cd9f713fb0e11038b87ca8f` |
| fix | 0068 only | `ac02b2f901b114bd3691facac6919c64b691eba9b4261c56bfd0ce577a5f57ca` |
| final | `231a04b`, the committed core | `189f08f7f42ee63d099153c4c5d7d6fd8c5446e6e2033c05e330b519b7e2a771` |

All three were built with the same pinned toolchain. Base is a rebuild of the
old source, not the core previously committed on `main` (`d7395b3a…`), so that
the toolchain and link options do not differ between arms. The base and fix
cores were throwaway builds from a dirty tree and are not in the repository.

Command for one run, in PowerShell from the repository root:

```powershell
$env:VIDEO = 'wgpu'; $env:PRESENTER = 'webgpu'; $env:HEADED = '1'
$env:BASE_URL = 'http://127.0.0.1:8092/?coreid=sha256:189f08f7f42ee63d099153c4c5d7d6fd8c5446e6e2033c05e330b519b7e2a771'
node tools/boot-matrix.mjs --library D:/Data/Downloads --filter "paper mario" --duration 60 --out-dir .omx/ab3/0-final
```

`tools/boot-matrix.mjs` expands that to this URL. The other arms change only
`coreid`:

```text
http://127.0.0.1:8092/?coreid=sha256%3A189f08f7f42ee63d099153c4c5d7d6fd8c5446e6e2033c05e330b519b7e2a771&core=upstream&video=wgpu&presenter=webgpu&cpu=dual&speed=1&pacing=tick&present=full&wasmjit=1&jittier=guarded&jitwarmup=700&queue=4&oc=1&fastsw=1&metrics=1&probe=boot-matrix-paper-mario-the-thousand-year-door
```

[The JSON](wgpu-green-xfb-and-decode-2026-12-22.json) has all three URLs, every
run in the order it ran, the green percentage of each screenshot and artifact
hashes. Screenshots contain game artwork, so they are not committed.

## Limits

- **The machine was not idle.** Other jobs were running throughout; processor
  utility just before each run ranged from 30.9% to 99.5%.
- Two earlier batches without pinning (6 and 8 pairs, fix against final) are in
  the JSON as `supersededUnpinnedBatches`. The same core ranged from about 9 to
  26 FPS in them. Their paired means were −10.70% (SE 12.11) and −12.77%
  (SE 11.33), and they are not used for any conclusion.
- One game, one machine, one GPU, the first 60 seconds with no input. Gameplay,
  Wii titles and other GPUs were not tested.
- Arms can reach different scenes at the same second, so FPS is not a
  fixed-work comparison.
- `boot-matrix` gave 22 of these runs the verdict `black`, including runs with a
  correct picture. It does not sample pixels on `video=wgpu`, so the screenshots
  are the evidence here.
- In longer 100 s runs, two on the final core and one on the software renderer
  showed no green frames and reached the same title and save-file screens.
