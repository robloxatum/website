// The owner's activity log and its filter (src/lib/activity.ts). Run: npm test
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { ACTION_LABELS, ACTIVITY_TYPES } from "../src/lib/activity.ts";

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
});
