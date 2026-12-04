"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readPolicies } = require("../api/fusion-policies");

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ENDPOINT = "11111111-1111-4111-8111-111111111111";
const GROUP = "22222222-2222-4222-8222-222222222222";
const PARENT = "22222222-2222-4222-8222-222222222200";
const PERSON = "33333333-3333-4333-8333-333333333333";
const USER_GROUP = "44444444-4444-4444-8444-444444444444";

function policy(over = {}) {
  return {
    id: over.id || "00000000-0000-4000-8000-000000000001",
    name: over.name || "Base Policy",
    type: over.type || "threat-protection",
    lockedByManagingAccount: false,
    priority: over.priority ?? 0,
    tenant: { id: TENANT },
    enabled: over.enabled ?? true,
    appliesTo: over.appliesTo ?? { endpoints: [], endpointGroups: [] },
    updatedAt: "2026-12-04T12:00:00.000Z",
    ...over,
  };
}

function ctx(items, over = {}) {
  const pages = { current: 1, total: 1, items: items.length };
  return {
    endpointId: ENDPOINT,
    tenantId: TENANT,
    endpointType: "computer",
    platform: "windows",
    groupId: GROUP,
    groupIds: [GROUP, PARENT],
    personId: PERSON,
    userGroupIds: over.userGroupIds || [],
    problem(code, message, status) {
      const error = new Error(message);
      error.sophos = code;
      error.status = status;
      throw error;
    },
    async get(path) {
      assert.match(path, /^\/endpoint\/v1\/policies\?/);
      const url = new URL("https://example.invalid" + path);
      const type = url.searchParams.get("policyType");
      const selected = type ? items.filter(p => p.type === type) : items;
      return { items: selected, pages: { ...pages, items: selected.length } };
    },
  };
}

const windowsTypes = [
  "threat-protection", "peripheral-control", "application-control",
  "agent-updating", "data-collection-and-investigation", "device-encryption",
  "windows-firewall", "endpoint-dns-protection", "web-control",
];

function bases() {
  return windowsTypes.map((type, i) => policy({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    name: "Base Policy",
    type,
    priority: 0,
    appliesTo: type === "web-control" ? { users: [], userGroups: [] } : { endpoints: [], endpointGroups: [] },
  }));
}

test("falls back to the base policy when nothing more specific matches", async () => {
  const result = await readPolicies(ctx(bases()));
  assert.equal(result.applied.length, windowsTypes.length);
  for (const row of result.applied) {
    assert.equal(row.name, "Base Policy");
    assert.equal(row.base, true);
    assert.equal(row.source, "base");
  }
  const threat = result.applied.find(p => p.type === "threat-protection");
  assert.ok(threat);
});

test("a direct endpoint assignment beats the base policy", async () => {
  const items = [...bases(), policy({
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    name: "Lab Windows",
    type: "threat-protection",
    priority: 10,
    appliesTo: { endpoints: [ENDPOINT], endpointGroups: [] },
  })];
  const result = await readPolicies(ctx(items));
  const threat = result.applied.find(p => p.type === "threat-protection");
  assert.deepEqual(threat, { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Lab Windows",
    type: "threat-protection", base: false, source: "device", priority: 10 });
  const peripheral = result.applied.find(p => p.type === "peripheral-control");
  assert.equal(peripheral.source, "base");
});

test("matches endpoint groups, including a parent in the documented group hierarchy", async () => {
  const items = [...bases(), policy({
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    name: "Engineering group",
    type: "peripheral-control",
    priority: 4,
    appliesTo: { endpoints: [], endpointGroups: [PARENT] },
  })];
  const result = await readPolicies(ctx(items));
  const row = result.applied.find(p => p.type === "peripheral-control");
  assert.equal(row.name, "Engineering group");
  assert.equal(row.source, "group");
});

test("matches a user policy via the endpoint's associated person", async () => {
  const items = [...bases(), policy({
    id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    name: "Signed-in user",
    type: "web-control",
    priority: 8,
    appliesTo: { users: [PERSON], userGroups: [] },
  })];
  const result = await readPolicies(ctx(items));
  const row = result.applied.find(p => p.type === "web-control");
  assert.equal(row.name, "Signed-in user");
  assert.equal(row.source, "user");
  assert.equal(row.base, false);
});

test("matches appliesTo.userGroups only when the endpoint scope has those group IDs", async () => {
  const extra = policy({
    id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    name: "Analysts",
    type: "application-control",
    priority: 6,
    appliesTo: { users: [], userGroups: [USER_GROUP] },
  });
  const missed = await readPolicies(ctx([...bases(), extra]));
  assert.equal(missed.applied.find(p => p.type === "application-control").source, "base");
  const hit = await readPolicies(ctx([...bases(), extra], { userGroupIds: [USER_GROUP] }));
  assert.equal(hit.applied.find(p => p.type === "application-control").name, "Analysts");
  assert.equal(hit.applied.find(p => p.type === "application-control").source, "user-group");
});

test("the highest priority enabled match wins; a disabled assignment is ignored", async () => {
  const items = [...bases(),
    policy({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", name: "Low", type: "threat-protection", priority: 2,
      appliesTo: { endpoints: [ENDPOINT], endpointGroups: [] } }),
    policy({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2", name: "High off", type: "threat-protection", priority: 20,
      enabled: false, appliesTo: { endpoints: [ENDPOINT], endpointGroups: [] } }),
    policy({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3", name: "Mid", type: "threat-protection", priority: 9,
      appliesTo: { endpoints: [], endpointGroups: [GROUP] } }),
  ];
  const result = await readPolicies(ctx(items));
  const row = result.applied.find(p => p.type === "threat-protection");
  assert.equal(row.name, "Mid");
  assert.equal(row.priority, 9);
  assert.equal(row.source, "group");
});
