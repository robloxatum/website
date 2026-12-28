// Festival mode: what officers read about a session. Run: npm test
import assert from "node:assert/strict";
import { it } from "node:test";
import { signUps, tableUrl } from "../src/lib/tabling.ts";

it("says how many signed up, and never a small finished count", () => {
  assert.equal(signUps({ joined: 0, few: false }), "0 sign-ups");
  assert.equal(signUps({ joined: 1, few: false }), "1 sign-up");
  assert.equal(signUps({ joined: 12, few: false }), "12 sign-ups");
  assert.equal(signUps({ joined: null, few: true }), "Fewer than 3 sign-ups");
});

it("links to the big screen with the label", () => {
  assert.equal(tableUrl("https://club.example/", "winterfest"), "https://club.example/table?src=winterfest");
});
