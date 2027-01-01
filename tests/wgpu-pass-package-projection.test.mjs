// The pass package projection: BeginPass..EndPass batches together, uploads
// before a begin stay unresolved rather than inventing ownership, nested
// begins and orphan ends are malformed, resets close everything, and the
// projection itself is strictly observational
import assert from "node:assert/strict";
import test from "node:test";

import {
  WGPU_PASS_PACKAGE_OP as OP,
  requestedWgpuPassPackageProjection,
  createWgpuPassPackageProjection,
} from "../src/wgpu-pass-package-projection.js";

test("the request flag parses ?wgpupackageprojection", () => {
  assert.equal(requestedWgpuPassPackageProjection("?wgpupackageprojection=1"), true);
  assert.equal(requestedWgpuPassPackageProjection("?wgpupackageprojection=0"), false);
  assert.equal(requestedWgpuPassPackageProjection("?other=1"), false);
});

test("a complete pass is one publication regardless of record count", () => {
  const p = createWgpuPassPackageProjection();
  p.observeConsumedRecord(OP.BEGIN_PASS, 0);
  p.observeConsumedRecord(OP.SET_PIPELINE, 1, 96);
  p.observeConsumedRecord(OP.DRAW, 2, 96);
  p.observeConsumedRecord(OP.END_PASS, 3, 96);
  const s = p.snapshot();
  assert.equal(s.legacy.publications, 1, "one BeginPass-through-EndPass batch");
  assert.equal(s.projected.completePassPackages, 1);
  assert.equal(s.legacy.records, 4);
  assert.equal(s.projected.recordReduction, 3, "4 records became 1 publication");
  assert.equal(s.projected.publicationReduction, 0);
  assert.equal(s.projected.publicationReductionClaimed, false);
});

test("pre-pass uploads stay unresolved instead of joining the pass", () => {
  const p = createWgpuPassPackageProjection();
  p.observeConsumedRecord(OP.UPLOAD_TEXTURE, 0, 4096);
  p.observeConsumedRecord(OP.CREATE_BUFFER, 1, 128);
  p.observeConsumedRecord(OP.BEGIN_PASS, 2);
  p.observeConsumedRecord(OP.DRAW, 3, 96);
  p.observeConsumedRecord(OP.END_PASS, 4, 96);
  const s = p.snapshot();
  assert.equal(s.legacy.publications, 3, "each outside record published alone plus the pass");
  assert.equal(s.ownership.unresolvedPrePassUploads, 1);
  assert.equal(s.ownership.unresolvedOutsideResources, 1);
  assert.ok(s.records.uploadBytes >= 4096);
});

test("a nested begin finalizes the open pass as incomplete", () => {
  const p = createWgpuPassPackageProjection();
  p.observeConsumedRecord(OP.BEGIN_PASS, 0);
  p.observeConsumedRecord(OP.DRAW, 1);
  p.observeConsumedRecord(OP.BEGIN_PASS, 2);
  p.observeConsumedRecord(OP.END_PASS, 3);
  const s = p.snapshot();
  assert.equal(s.records.nestedPasses, 1);
  assert.equal(s.boundaries.incompletePasses, 1);
  assert.equal(s.projected.completePassPackages, 1);
  assert.equal(s.legacy.publications, 2);
});

test("an orphan end pass is malformed and flushes the outside segment", () => {
  const p = createWgpuPassPackageProjection();
  p.observeConsumedRecord(OP.END_PASS, 0);
  const s = p.snapshot();
  assert.equal(s.records.malformed, 1);
  assert.equal(s.projected.outsideSegments, 1);
});

test("a reset keeps its kind, closes the open pass and bumps the epoch", () => {
  const p = createWgpuPassPackageProjection();
  p.observeConsumedRecord(OP.BEGIN_PASS, 0);
  p.observeConsumedRecord(OP.DRAW, 1);
  p.reset("device-loss");
  p.observeConsumedRecord(OP.UPLOAD_TEXTURE, 2, 2048);
  p.reset("device-loss");
  const s = p.snapshot();
  assert.equal(s.boundaries.resets, 2);
  assert.equal(s.boundaries.resetKinds["device-loss"], 2);
  assert.equal(s.epochs.lifecycle, 2);
  assert.equal(s.epochs.submission, 0);
  assert.equal(s.boundaries.incompletePasses, 1, "the pass died with the reset");
});

test("a submit-present flushes the outside segment and bumps the submission epoch", () => {
  const p = createWgpuPassPackageProjection();
  p.observeConsumedRecord(OP.SUBMIT_PRESENT, 0, 96);
  p.observeConsumedRecord(OP.UPLOAD_TEXTURE, 1, 512);
  p.observeConsumedRecord(OP.SUBMIT_PRESENT, 2, 96);
  const s = p.snapshot();
  assert.equal(s.epochs.submission, 2);
  assert.equal(s.projected.outsideSegments, 2);
});

test("junk records count as malformed and land in the unsupported histogram", () => {
  const p = createWgpuPassPackageProjection();
  p.observeConsumedRecord(999, 0);
  p.observeConsumedRecord("not-a-number", 1);
  const s = p.snapshot();
  assert.equal(s.records.unsupported, 2);
  assert.equal(s.unsupportedOpHistogram["999"], 1);
  assert.equal(s.unsupportedOpHistogram["4294967295"], 1, "the junk string became the max op, not a count of one");
  assert.equal(s.records.malformed, 1, "only the non-integer is malformed");
  assert.equal(s.replayBehaviorChanged, false);
  assert.equal(s.projectionOnly, true);
  assert.equal(s.runtimeEligible, false);
  assert.ok(Array.isArray(s.limitations) && s.limitations.length === 3);
});
