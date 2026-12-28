// Where sign-ups come from (src/lib/join-source.ts). Run: npm test
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { countingSince, joinSource, joinSourceRows, rememberJoinSource } from "../src/lib/join-source.ts";

describe("join source", () => {
  afterEach(() => void delete globalThis.sessionStorage);
  const storage = (extra = {}) => {
    const kept = new Map();
    globalThis.sessionStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), ...extra };
  };
  it("keeps the last label, and a visit without one doesn't clear it", () => {
    storage();
    assert.equal(joinSource(), "");
    rememberJoinSource("diag-board");
    rememberJoinSource("");
    assert.equal(joinSource(), "diag-board");
    rememberJoinSource("instagram");
    assert.equal(joinSource(), "instagram");
  });
  it("works without storage: no label", () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    storage({ getItem: blocked, setItem: blocked });
    rememberJoinSource("x");
    assert.equal(joinSource(), "");
  });
  it("rows: Unknown is named as such, Other comes last and only when there is one", () => {
    const sources = [{ label: "unknown", joined: 9 }, { label: "poster", joined: 4 }];
    assert.deepEqual(joinSourceRows({ since: "2027-01-04", sources, other: 3 }), [
      { name: "Unknown (no label)", joined: 9, named: false },
      { name: "poster", joined: 4, named: true },
      { name: "Other (fewer than 3 each)", joined: 3, named: false },
    ]);
    assert.equal(joinSourceRows({ since: null, sources: [], other: 0 }).length, 0);
  });
  it("says when counting began only if the range starts before that", () => {
    assert.equal(countingSince("2027-01-04", null), "Counting began the week of Jan 4, 2027.");
    assert.equal(countingSince("2027-01-04", new Date("2027-01-01T05:00:00Z")), "Counting began the week of Jan 4, 2027.");
    assert.equal(countingSince("2027-01-04", new Date("2027-02-01T05:00:00Z")), null);
    assert.equal(countingSince(null, null), null);
  });
});
