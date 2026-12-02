"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { createPreviewSophos, PREVIEW_TENANT } = require("../api/preview-sophos.js");
const { prepareHttpIngest } = require("../api/ai-http-ingest.js");

const real = { status: () => ({ connected: false }), connect: () => { throw new Error("real connect called"); }, other: () => "kept" };

test("the preview tenant is connected, synthetic and says so", () => {
  const s = createPreviewSophos(real);
  const status = s.status();
  assert.equal(s.connected(), true);
  assert.equal(status.connected, true);
  assert.equal(status.preview, true);
  assert.equal(status.tenant.id, PREVIEW_TENANT.id);
  assert.match(status.tenant.name, /synthetic/i);
  assert.equal(s.other(), "kept");
});

test("the preview tenant cannot be replaced or disconnected", () => {
  const s = createPreviewSophos(real);
  assert.throws(() => s.connect({}), (e) => e.status === 409);
  assert.throws(() => s.disconnect("x"), (e) => e.status === 409);
});

test("the preview ingest grant never reaches the network", async () => {
  const s = createPreviewSophos(real);
  const grant = s.savedHttpIngest();
  assert.equal(grant.preview, true);
  let called = false;
  const prepared = prepareHttpIngest({ grant, raw: '{"event":"labops-preview"}', contentType: "application/json" }, () => { called = true; });
  const result = await prepared.send();
  assert.equal(result.status, "accepted");
  assert.equal(result.preview, true);
  assert.equal(called, false);
});

test("installers and protection are empty in preview", async () => {
  const s = createPreviewSophos(real);
  assert.deepEqual((await s.installerCatalog()).installers, []);
  assert.deepEqual((await s.protection()).instances, {});
  assert.deepEqual(await s.detectionSearch(), []);
});
