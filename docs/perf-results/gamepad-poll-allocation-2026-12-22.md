# Idle gamepad poll: allocation and time, 2026-12-22

`pollGamepad` in `src/app.js` reads the pad and compares it with the last state
at 500 Hz, also while nothing is touched. The old code built a new `Set` and
state object on every read and compared them through iterators.

## Method

- Intel Core i9-14900KF, Windows 11, Node v24.13.0 with `--expose-gc`.
- One resting standard pad with 17 buttons and four axes inside the deadzone.
- One poll is `readGamepadInput` plus `gamepadInputsEqual` from `src/input.js`.
  The new code passes its scratch object, as `pollGamepad` does.
- Per process: 200,000 warm-up polls, 1,000,000 timed polls, `gc()`, then the
  growth of `heapUsed` over 2,000 polls.
- Seven processes per version, alternating `main` (`7e38409`) and this change.

## Results

| Trial | main ns | new ns | main bytes | new bytes |
| --- | ---: | ---: | ---: | ---: |
| 1 | 684.6 | 620.0 | 689.9 | 17.6 |
| 2 | 780.4 | 266.6 | 689.9 | 17.6 |
| 3 | 590.0 | 241.3 | 689.9 | 17.6 |
| 4 | 633.9 | 242.9 | 689.9 | 17.6 |
| 5 | 582.6 | 266.2 | 689.9 | 17.6 |
| 6 | 600.9 | 274.9 | 689.9 | 17.6 |
| 7 | 851.1 | 292.0 | 689.9 | 17.6 |
| Median | 633.9 | 266.6 | 689.9 | 17.6 |

At 500 polls per second that is about 345 KB/s of garbage before and 9 KB/s
after.

## Not verified

- This is a Node microbenchmark of two functions. `navigator.getGamepads()`,
  which allocates on its own, is not included.
- No change in frame rate, frame pacing or browser GC pauses was measured, and
  none is claimed. The time saved is under 0.02% of one core.
