import assert from "node:assert/strict";
import { test } from "node:test";
import { eventVersion } from "../src/lib/event-version.ts";

const event = {
  title: "Game Night", location: "BBB 1670", description: "Bring a laptop", starts_at: "2026-12-01T23:00:00+00:00", ends_at: "2026-12-02T01:00:00+00:00",
  category: "game_night", capacity: null, flyer_path: null, cover_path: null, recap_url: null,
};

test("event version: the same for the same details, however the time is written", () => {
  assert.equal(eventVersion(event), eventVersion({ ...event, starts_at: "2026-12-01T23:00:00.000Z", checkin_open: true }));
});

test("event version: different when any detail changes", () => {
  const changes = { title: "x", location: "x", description: "x", starts_at: "2026-12-01T22:00:00Z", ends_at: "2026-12-02T02:00:00Z", category: "social", capacity: 5, flyer_path: "a", cover_path: "b", recap_url: "c" };
  const seen = new Set([eventVersion(event), ...Object.entries(changes).map(([k, v]) => eventVersion({ ...event, [k]: v }))]);
  assert.equal(seen.size, 1 + Object.keys(changes).length);
});
