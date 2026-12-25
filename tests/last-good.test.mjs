// A failed database read never replaces good data with nothing (src/lib/last-good.ts).
// e2e/events-cache.spec.ts does it with the real pages. Run: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { lastGood, rows } from "../src/lib/last-good.ts";

const down = async () => {
  throw new Error("database down");
};
const quietly = async (t, run) => {
  t.mock.method(console, "error", () => {});
  return run();
};

it("a good read is used and remembered; a failed one gives the last good result", (t) =>
  quietly(t, async () => {
    assert.deepEqual(await lastGood("a", async () => ["one"]), { value: ["one"], fresh: true });
    assert.deepEqual(await lastGood("a", down), { value: ["one"], fresh: false });
    assert.deepEqual(await lastGood("a", async () => ["two"]), { value: ["two"], fresh: true });
    assert.deepEqual(await lastGood("a", down), { value: ["two"], fresh: false });
  }));

it("an empty answer is a real answer: it replaces the old one", (t) =>
  quietly(t, async () => {
    await lastGood("b", async () => ["one"]);
    assert.deepEqual(await lastGood("b", async () => []), { value: [], fresh: true });
    assert.deepEqual(await lastGood("b", down), { value: [], fresh: false });
  }));

it("tries twice before giving up", async () => {
  let tries = 0;
  const once = async () => {
    if (++tries === 1) throw new Error("blip");
    return "ok";
  };
  assert.deepEqual(await lastGood("c", once), { value: "ok", fresh: true });
  assert.equal(tries, 2);
});

it("with nothing remembered it throws, so Next keeps the page it has (and a build stops)", (t) =>
  quietly(t, async () => {
    await assert.rejects(lastGood("d", down), /database down/);
  }));

it("a Supabase error counts as a failed read", () => {
  assert.throws(() => rows({ data: null, error: { message: "nope" } }), /nope/);
  assert.deepEqual(rows({ data: [1], error: null }), [1]);
});

it("every cached database read goes through it", () => {
  for (const f of ["events", "announcements", "site-content-data"]) {
    const src = readFileSync(new URL(`../src/lib/${f}.ts`, import.meta.url), "utf8");
    assert.equal(src.split('"use cache";').length, src.split("publicRead(").length, f);
    assert.doesNotMatch(src, /console\.error|data \?\? /, f);
  }
});
