// Club roles (src/lib/roles.ts). Run: npm test
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isRole, roleOf, ROLES, titleName } from "../src/lib/roles.ts";

describe("roles", () => {
  it("come from is_officer and the title", () => {
    assert.equal(roleOf({ is_officer: false, club_title: null }), "member");
    assert.equal(roleOf({ is_officer: false, club_title: "committee" }), "committee");
    assert.equal(roleOf({ is_officer: true, club_title: null }), "officer");
    assert.equal(roleOf({ is_officer: true, club_title: "director" }), "director");
  });
  it("only the four can be asked for", () => {
    for (const r of ROLES) assert.equal(isRole(r), true);
    for (const r of ["owner", "Director", "", null, undefined, 1, ["officer"]]) assert.equal(isRole(r), false);
  });
  it("exports name only titles", () => {
    assert.deepEqual(["director", "committee", null].map((club_title) => titleName({ club_title })), ["Director", "Committee", ""]);
  });
});
