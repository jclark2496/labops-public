"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const os = require("os");
const fs = require("fs");
const path = require("path");
const S = require("../api/detect-schedules.js");

const atomicWriteJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v));
function tmp() { return path.join(os.tmpdir(), "detsch-" + Math.random().toString(16).slice(2) + ".json"); }

test("validateSchedule accepts a valid daily schedule and rejects bad input", () => {
  const v = S.validateSchedule({ categories: ["ai-apps"], targets: [200], recurrence: { type: "daily", time: "09:00" } }, { categoryIds: ["ai-apps", "malware-av"] });
  assert.deepEqual(v.categories, ["ai-apps"]);
  assert.deepEqual(v.targets, [200]);
  assert.equal(v.recurrence.type, "daily");
  assert.throws(() => S.validateSchedule({ categories: [], targets: [200], recurrence: { type: "daily", time: "09:00" } }));
  assert.throws(() => S.validateSchedule({ categories: ["x"], targets: [200], recurrence: { type: "daily", time: "09:00" } }, { categoryIds: ["ai-apps"] }));
  assert.throws(() => S.validateSchedule({ categories: ["ai-apps"], targets: [0], recurrence: { type: "daily", time: "09:00" } }));
  assert.throws(() => S.validateSchedule({ categories: ["ai-apps"], targets: [200], recurrence: { type: "daily", time: "25:00" } }));
  assert.throws(() => S.validateSchedule({ categories: ["ai-apps"], targets: [200], recurrence: { type: "weekly", time: "09:00" } }));
  assert.throws(() => S.validateSchedule({ categories: ["ai-apps"], targets: [200], recurrence: { type: "interval", hours: 0 } }));
});

test("nextDue: daily rolls to tomorrow when the time has passed today", () => {
  const base = new Date(2026, 0, 1, 10, 0, 0, 0).getTime(); // 10:00
  const at9 = S.nextDue({ type: "daily", time: "09:00" }, base);
  assert.equal(new Date(at9).getDate(), 2);
  assert.equal(new Date(at9).getHours(), 9);
  const at11 = S.nextDue({ type: "daily", time: "11:00" }, base);
  assert.equal(new Date(at11).getDate(), 1);
});

test("nextDue: interval is N hours out; weekly lands on the weekday", () => {
  const base = new Date(2026, 0, 1, 10, 0, 0, 0).getTime(); // Thu Jan 1 2026
  assert.equal(S.nextDue({ type: "interval", hours: 6 }, base), base + 6 * 3600 * 1000);
  const mon = S.nextDue({ type: "weekly", weekday: "mon", time: "08:00" }, base);
  assert.equal(new Date(mon).getDay(), 1);
  assert.equal(new Date(mon).getHours(), 8);
  assert.ok(mon > base);
});

test("store add/list/setEnabled/remove and due/markRan lifecycle", () => {
  const file = tmp();
  const store = S.createStore({ file, atomicWriteJson });
  const s = store.add(S.validateSchedule({ categories: ["ai-apps"], targets: [200], recurrence: { type: "interval", hours: 1 } }));
  assert.ok(S.SCHEDULE_ID.test(s.id));
  assert.equal(store.list().length, 1);
  assert.equal(store.due(s.nextRunAt - 1).length, 0);
  assert.equal(store.due(s.nextRunAt + 1).length, 1);
  store.setEnabled(s.id, false);
  assert.equal(store.due(s.nextRunAt + 1).length, 0);
  store.setEnabled(s.id, true);
  const before = store.list()[0].nextRunAt;
  store.markRan(s.id, s.nextRunAt + 1);
  assert.ok(store.list()[0].nextRunAt > before);
  assert.equal(store.list()[0].lastRunAt, s.nextRunAt + 1);
  assert.equal(store.remove(s.id), true);
  assert.equal(store.list().length, 0);
  fs.unlinkSync(file);
});

test("tick runs each due schedule once and records a run", async () => {
  const file = tmp();
  const store = S.createStore({ file, atomicWriteJson });
  const s = store.add(S.validateSchedule({ categories: ["ai-apps"], targets: [200], recurrence: { type: "interval", hours: 1 } }));
  let calls = 0;
  const n = await S.tick(store, s.nextRunAt + 1, async () => { calls++; return "dispatched"; });
  assert.equal(n, 1);
  assert.equal(calls, 1);
  assert.equal(store.runs().length, 1);
  // not due again immediately
  const n2 = await S.tick(store, s.nextRunAt + 2, async () => { calls++; return "x"; });
  assert.equal(n2, 0);
  assert.equal(calls, 1);
  fs.unlinkSync(file);
});
