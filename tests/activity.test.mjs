// The owner's activity log and its filter (src/lib/activity.ts). Run: npm test
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { ACTION_LABELS, ACTIVITY_TYPES, describeChange } from "../src/lib/activity.ts";

const actions = Object.keys(ACTION_LABELS).sort();

describe("activity log", () => {
  it("names every action the database can record", () => {
    const dir = new URL("../supabase/migrations/", import.meta.url);
    const checks = readdirSync(dir)
      .sort()
      .flatMap((f) => [...readFileSync(new URL(f, dir), "utf8").matchAll(/audit_log_action_check check \(action in \(([^)]*)\)/g)]);
    const allowed = [...checks.at(-1)[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    assert.deepEqual(actions, allowed);
  });
  it("each action is under one filter", () => {
    assert.deepEqual(ACTIVITY_TYPES.flatMap((t) => t.actions).sort(), actions);
    assert.equal(new Set(ACTIVITY_TYPES.map((t) => t.id)).size, ACTIVITY_TYPES.length);
  });
  it("says what an edit changed", () => {
    assert.equal(describeChange({ field: "title", from: "Jam", to: "Game Jam" }), "Title: Jam → Game Jam");
    assert.equal(describeChange({ field: "capacity", to: 40 }), "Capacity: none → 40");
    assert.equal(describeChange({ field: "capacity", from: 40 }), "Capacity: 40 → none");
    assert.equal(describeChange({ field: "location", from: "", to: "BBB 1670" }), "Location: none → BBB 1670");
    assert.equal(describeChange({ field: "recap", to: "https://instagram.com/p/x" }), "Recap link: none → https://instagram.com/p/x");
    assert.equal(describeChange({ field: "flyer" }), "Flyer changed");
    assert.equal(describeChange({ field: "category", from: "a", to: "b" }, (f, v) => `${f}-${v}`), "Category: category-a → category-b");
  });
});
