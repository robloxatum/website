// Dates in the officers' spreadsheets (src/lib/time.ts). Run: npm test
import assert from "node:assert/strict";
import { it } from "node:test";
import { exportDate, exportDateTime } from "../src/lib/time.ts";

it("exports write full dates, in Ann Arbor time", () => {
  // 8:04 PM on Christmas Day there; already the 26th in UTC.
  assert.equal(exportDate("2026-12-26T01:04:59Z"), "2026-12-25");
  assert.equal(exportDateTime("2026-12-26T01:04:59Z"), "2026-12-25 20:04");
  assert.equal(exportDateTime("2027-07-01T16:00:00Z"), "2027-07-01 12:00");
});
