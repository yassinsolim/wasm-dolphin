// Reply planning for the disc/worker channel: which replies get dropped on
// the wire, how big they estimate, and where transferables ride. The
// one-way/suppress basics are covered in upstream-worker-protocol.test.mjs;
// this file pins the transferable extraction and the estimate accounting.
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildWorkerErrorReply,
  isStrictOneWayWorkerRequest,
  planWorkerSuccessReply,
} from "../src/upstream-worker-protocol.js";

test("transferables are stripped from the payload and ride the transfer list", () => {
  const buffer = new ArrayBuffer(8);
  const planned = planWorkerSuccessReply(
    { id: 1, type: "runFrame" },
    { frame: 1, transfer: [buffer], extra: true }
  );
  assert.deepEqual(planned.transfer, [buffer]);
  assert.deepEqual(planned.reply, { id: 1, ok: true, extra: true, frame: 1 }, "no transfer key leaks into the reply");
});

test("the one-way estimate counts the reply the host would have parsed", () => {
  const request = { type: "setInputMask", oneWay: true };
  const planned = planWorkerSuccessReply(request, { ok: true });
  // reply = { id: undefined, ok: true } → JSON.stringify = '{"ok":true}'
  assert.equal(planned.estimatedReplyJsonBytes, new TextEncoder().encode(JSON.stringify(planned.reply)).byteLength);
  // a normal request pays nothing because it always gets a reply
  const rpc = planWorkerSuccessReply({ id: 3, type: "runFrame" }, { ok: true });
  assert.equal(rpc.estimatedReplyJsonBytes, 0);
});

test("a one-way request with an explicit id is ordinary RPC", () => {
  const planned = planWorkerSuccessReply({ id: 5, type: "setInputState", oneWay: true }, {});
  assert.equal(planned.oneWay, false);
  assert.equal(planned.suppress, false);
  assert.equal(isStrictOneWayWorkerRequest({ type: "setInputState", oneWay: true }), true);
  assert.equal(isStrictOneWayWorkerRequest(null), false, "null messages are not one-way");
});

test("error replies echo the request id and stringify whatever error they get", () => {
  assert.deepEqual(buildWorkerErrorReply({ id: 12 }, new Error("boom")), {
    id: 12,
    ok: false,
    error: "Error: boom",
  });
  assert.deepEqual(buildWorkerErrorReply({ id: 13 }, 42), {
    id: 13,
    ok: false,
    error: "42",
  });
  assert.deepEqual(buildWorkerErrorReply(null, "no id at all"), {
    id: undefined,
    ok: false,
    error: "no id at all",
  });
});

test("the transfer list defaults to empty for hand-built callers", () => {
  const planned = planWorkerSuccessReply({ id: 2, type: "runFrame" }, {});
  assert.deepEqual(planned.transfer, []);
  // a null result also plans cleanly
  const empty = planWorkerSuccessReply({ id: 2, type: "runFrame" }, null);
  assert.deepEqual(empty.reply, { id: 2, ok: true });
  assert.deepEqual(empty.transfer, []);
});
