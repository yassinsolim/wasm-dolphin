// §28bt cold-boot re-dispatch ON (the product default, set explicitly) on a
// cold launch (NO savestate). Tests whether re-dispatch stalls at the intro
// cutscene while the re-dispatch-off baseline (cold-off) progresses.
// Out: .omx/menu-progress/cold-on
process.env.VIDEO = "software";
process.env.PRESENTER = "webgpu";
process.env.FORCEJIT = "1";
process.env.JITWARMUP = "700";
process.env.DURATION = "200";
process.env.BASE_URL = "http://127.0.0.1:8081/";
process.env.REDISPATCH = "1";
delete process.env.SAVE_STATE_URL;
delete process.env.DISABLE;

process.argv = [
  process.argv[0],
  new URL("./menu-progress-validate.mjs", import.meta.url).pathname,
  "--out-dir",
  ".omx/menu-progress/cold-on",
];

await import("./menu-progress-validate.mjs");
