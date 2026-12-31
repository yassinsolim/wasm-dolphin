// §28bt cold-boot baseline: block re-dispatch OFF through ?redispatch=0.
// The product default is ON, so the escape hatch must be explicit; deleting
// REDISPATCH would run the same configuration as _run-coldboot-on.mjs.
// Confirms a cold launch boot -> save-prompt -> intro cutscene -> menu
// progresses cleanly. Out: .omx/menu-progress/cold-off
process.env.VIDEO = "software";
process.env.PRESENTER = "webgpu";
process.env.FORCEJIT = "1";
process.env.JITWARMUP = "700";
process.env.DURATION = "200";
process.env.BASE_URL = "http://127.0.0.1:8081/";
delete process.env.SAVE_STATE_URL;
delete process.env.DISABLE;
process.env.REDISPATCH = "0";

process.argv = [
  process.argv[0],
  new URL("./menu-progress-validate.mjs", import.meta.url).pathname,
  "--out-dir",
  ".omx/menu-progress/cold-off",
];

await import("./menu-progress-validate.mjs");
