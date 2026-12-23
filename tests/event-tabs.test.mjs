// Which tab the officer event page opens on. Run: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultEventTab, isEventTab } from "../src/lib/event-tabs.ts";

const START = Date.parse("2026-10-02T22:00:00Z");
const H = 3600_000;
const event = {
  starts_at: new Date(START).toISOString(),
  ends_at: new Date(START + 2 * H).toISOString(),
  state: "active",
};

test("the officer event page opens on Details before, Check-in during, Attendance after", () => {
  assert.equal(defaultEventTab(event, false, START - H), "details");
  assert.equal(defaultEventTab(event, false, START), "checkin");
  assert.equal(defaultEventTab(event, false, START + H), "checkin");
  assert.equal(defaultEventTab(event, false, START + 2 * H), "attendance");
});

test("open check-in means Check-in, even early or reopened after the end", () => {
  assert.equal(defaultEventTab(event, true, START - H), "checkin");
  assert.equal(defaultEventTab(event, true, START + 3 * H), "checkin");
});

test("cancelled and archived events open on Attendance", () => {
  for (const state of ["cancelled", "archived"]) assert.equal(defaultEventTab({ ...event, state }, false, START + H), "attendance");
});

test("only real tab names count", () => {
  assert.ok(isEventTab("raffle"));
  for (const v of ["", "Raffle", "analytics", null, undefined]) assert.ok(!isEventTab(v));
});
