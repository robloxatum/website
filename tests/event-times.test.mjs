import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canExtend, eventTimeWarning, extendedEnd, opensEarly } from "../src/lib/event-times.ts";
import { isCheckinOpen } from "../src/lib/checkin-state.ts";

const now = Date.parse("2026-12-25T00:00:00Z");
const at = (min) => new Date(now + min * 60_000).toISOString();

describe("event time warnings", () => {
  const warn = (s, e, before) => eventTimeWarning({ startsAt: at(s), endsAt: at(e) }, before, now);
  it("says nothing about ordinary times, or times refused anyway", () => {
    assert.equal(warn(60, 180), null);
    assert.equal(warn(-60, 60), null);
    assert.equal(warn(60, 60), null);
    assert.equal(eventTimeWarning({ startsAt: null, endsAt: at(1) }, {}, now), null);
  });
  it("warns about an end that has passed, a very short event, and one about to end", () => {
    assert.match(warn(-120, -1), /already passed/);
    assert.match(warn(60, 70), /only 10 minutes long/);
    assert.match(warn(60, 61), /only 1 minute long/);
    assert.match(warn(-120, 5), /ends in 5 minutes/);
  });
  it("doesn't warn when the times weren't changed", () => {
    assert.equal(warn(-120, -1, { startsAt: at(-120), endsAt: at(-1) }), null);
    assert.match(warn(-120, -1, { startsAt: at(-120), endsAt: at(60) }), /already passed/);
  });
});

it("asks before opening check-in more than 2 hours before the start", () => {
  assert.equal(opensEarly(at(120), now), null);
  assert.equal(opensEarly(at(-30), now), null);
  assert.equal(opensEarly(at(121), now), "2 hours");
  assert.equal(opensEarly(at(47 * 60), now), "47 hours");
  assert.equal(opensEarly(at(5 * 24 * 60 + 90), now), "5 days");
  assert.equal(opensEarly("nonsense", now), null);
});

describe("extend 30 min", () => {
  it("is offered around the end only", () => {
    assert.equal(canExtend(at(61), now), false);
    assert.equal(canExtend(at(60), now), true);
    assert.equal(canExtend(at(-179), now), true);
    assert.equal(canExtend(at(-180), now), false);
  });
  it("adds to the end, or to now once it has ended", () => {
    assert.equal(extendedEnd(at(10), now), at(40));
    assert.equal(extendedEnd(at(-10), now), at(30));
  });
});

describe("is check-in open", () => {
  const e = { checkin_open: true, checkin_reopened: false, checkin_reopened_until: null, ends_at: at(10) };
  it("follows the end time, then the hour after a reopen (same as the database)", () => {
    assert.equal(isCheckinOpen(e, now), true);
    assert.equal(isCheckinOpen({ ...e, checkin_open: false }, now), false);
    assert.equal(isCheckinOpen({ ...e, ends_at: at(-1) }, now), false);
    const reopened = { ...e, ends_at: at(-1), checkin_reopened: true };
    assert.equal(isCheckinOpen({ ...reopened, checkin_reopened_until: at(1) }, now), true);
    assert.equal(isCheckinOpen({ ...reopened, checkin_reopened_until: at(0) }, now), false);
    assert.equal(isCheckinOpen(reopened, now), false);
  });
});
