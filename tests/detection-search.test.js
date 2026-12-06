"use strict";
// Check results in Fusion: the detection search query and what is shown when Sophos refuses it.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http");
const createSophos = require("../api/sophos.js");

const TENANT = "11111111-2222-4333-8444-555555555555";
const SECRET_TOKEN = "tok_" + "A1b2C3d4".repeat(8);

async function harness(graphql) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = ""; req.on("data", c => body += c);
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.url.startsWith("/api/v2/oauth2/token")) return res.end(JSON.stringify({ access_token: SECRET_TOKEN, expires_in: 3600 }));
      if (req.url === "/graphql") { const json = JSON.parse(body); seen.push({ json, headers: req.headers }); const r = graphql(json); res.statusCode = r.status || 200; return res.end(JSON.stringify(r.body)); }
      res.statusCode = 404; res.end("{}");
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const origin = "http://127.0.0.1:" + server.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "labops-ds-"));
  fs.writeFileSync(path.join(dir, "sophos.json"), JSON.stringify({ schemaVersion: 1, links: {}, secret: { nonce: "n", tag: "t", data: "d" },
    connection: { clientId: "client-1", tenantId: TENANT, groupName: "LabOps", connectedAt: new Date().toISOString(), apiBase: origin, licensedProducts: [] } }), { mode: 0o600 });
  const err = (status, message) => Object.assign(new Error(message), { status });
  const sophos = createSophos({ stateDir: dir, test: true, testUrl: origin, err, audit() {}, seal() { throw new Error("no"); },
    open: () => "client-secret", atomicWriteJson() {}, validTime: v => Number.isFinite(Date.parse(v)) });
  sophos.load();
  return { sophos, seen, close: () => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const alert = (entities) => ({ id: "a1", metadata: { title: "Test alert", severity: 0.6, created_at: { seconds: 1764700000 } }, entities });
const ok = (list) => ({ body: { data: { detectionSearch: { status: "OK", reason: "", alerts: { total_results: list.length, list } } } } });
const run = (h) => h.sophos.detectionSearch({ tenantId: TENANT, since: "2026-12-02T12:11:32.036Z", host: "TARGET1" });

test("the query selects entities with a sub-selection, the attribution fields, and uses the same CQL as before", async () => {
  const h = await harness(() => ok([alert({ entities: ["hostName:TARGET1", "user:x"] })]));
  try {
    const rows = await run(h);
    const { query, variables } = h.seen[0].json;
    assert.match(query, /entities\s*\{\s*entities\s*\}/, "entities is an object in Sophos' schema and needs a sub-selection");
    assert.match(query, /threat_score_v2/);
    assert.match(query, /investigation_ids/);
    assert.match(query, /sensor_types/);
    assert.equal(variables.in.cql_query, "from alert where hostName = 'TARGET1' earliest='2026-12-02T12:11:32.036Z'");
    assert.equal(h.seen[0].headers["x-tenant-id"], TENANT);
    assert.deepEqual(rows.map(r => [r.id, r.host, r.title]), [["a1", "TARGET1", "Test alert"]]);
  } finally { h.close(); }
});

test("the older array shape of entities is still understood", async () => {
  const h = await harness(() => ok([alert(["hostName:LEGACY"])]));
  try { assert.equal((await run(h))[0].host, "LEGACY"); } finally { h.close(); }
});

test("a GraphQL validation error shows Sophos' code and message, never a token", async () => {
  const h = await harness(() => ({ status: 200, body: { errors: [{ message: `Field "entities" of type "EntityRelationships" must have a selection of subfields. Bearer ${SECRET_TOKEN}`, extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }] } }));
  try {
    await assert.rejects(run(h), e => {
      assert.equal(e.sophos, "failed");
      assert.match(e.message, /Sophos could not complete the detection search\. Sophos said: /);
      assert.match(e.message, /GRAPHQL_VALIDATION_FAILED/);
      assert.match(e.message, /must have a selection of subfields/);
      assert.equal(e.upstream.code, "GRAPHQL_VALIDATION_FAILED");
      assert.ok(!JSON.stringify([e.message, e.upstream]).includes(SECRET_TOKEN));
      return true;
    });
  } finally { h.close(); }
});

test("an HTTP error from Sophos is reported with its status, code and message", async () => {
  const h = await harness(() => ({ status: 500, body: { errors: [{ message: "internal error", extensions: { code: "INTERNAL_SERVER_ERROR" } }] } }));
  try {
    await assert.rejects(run(h), e => /HTTP 500 · INTERNAL_SERVER_ERROR · internal error/.test(e.message) && e.upstream.status === 500);
  } finally { h.close(); }
});

test("a permission error names the Central role to use", async () => {
  const h = await harness(() => ({ status: 200, body: { errors: [{ message: "denied", extensions: { code: "PERMISSION_DENIED" } }] } }));
  try {
    await assert.rejects(run(h), e => e.sophos === "not-permitted" && /Service Principal Read-Only or Super Admin/.test(e.message) && /Management/.test(e.message));
  } finally { h.close(); }
});

test("odd upstream codes and messages are cleaned before they are shown", async () => {
  const h = await harness(() => ({ status: 200, body: { errors: [{ message: "x".repeat(400) + "\nsecond line", extensions: { code: "not a code!" } }] } }));
  try {
    await assert.rejects(run(h), e => {
      assert.equal(e.upstream.code, null);
      assert.ok(e.upstream.message.length <= 200 && !/\n/.test(e.upstream.message));
      return true;
    });
  } finally { h.close(); }
});

test("the readback route and the Fusion check button carry the sanitized error through", () => {
  const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const server = read("api/server.js"), ui = read("nginx/html/fusion-simulations.js");
  assert.match(server, /errorCode/);
  assert.match(server, /errorStatus/);
  assert.match(ui, /spFusionProblem/);
  assert.match(read("nginx/html/shared.css"), /\.sp-fusion-err/);
});
