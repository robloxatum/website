import assert from "node:assert/strict";
import { it } from "node:test";
import { formatDateYearIfOld } from "../src/lib/time.ts";

it("last seen has the year once it isn't this year, by the club's clock", () => {
  const now = new Date("2027-01-01T04:00:00Z"); // still Dec 31, 2026 in Ann Arbor
  assert.equal(formatDateYearIfOld("2026-12-27T17:00:00Z", now), "Sun, Dec 27");
  assert.equal(formatDateYearIfOld("2025-12-27T17:00:00Z", now), "Sat, Dec 27, 2025");
  assert.equal(formatDateYearIfOld("2026-12-27T17:00:00Z", new Date("2027-01-02T17:00:00Z")), "Sun, Dec 27, 2026");
});
