// The Get involved form: what a member may send. Run: npm test
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readAnswer, WHY_MAX } from "../src/lib/involved.ts";

const A = "0f8fad5b-d9cb-469f-a165-70867728950e";
const B = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

describe("readAnswer", () => {
  it("keeps each pick once and tidies the text, line breaks included", () => {
    assert.deepEqual(readAnswer([A, B, A, "nope", null], " I like\r\nevents\t \n"), { ok: { roles: [A, B], why: "I like\nevents" } });
    assert.deepEqual(readAnswer([A], null), { ok: { roles: [A], why: "" } });
  });
  it("refuses no picks, too much text and control characters", () => {
    assert.ok("error" in readAnswer(["nope"], "x"));
    assert.ok("ok" in readAnswer([A], "x".repeat(WHY_MAX)));
    assert.ok("error" in readAnswer([A], "x".repeat(WHY_MAX + 1)));
    assert.ok("error" in readAnswer([A], "a\u0000b"));
  });
});
