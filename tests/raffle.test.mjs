// Raffle: the "First L." name rule (the real SQL function, run in PGlite),
// wheel names, and the wheel/reel landing on the winner. Run: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { cleanWheelName, reelStrip, sliceAtPointer, wheelNameError, wheelTarget, WHEEL_NAME_MAX } from "../src/lib/raffle.ts";

describe('"First L." (private.raffle_short_name, from the migration)', () => {
  let db;
  before(async () => {
    const sql = readFileSync(new URL("../supabase/migrations/20261214000000_raffle.sql", import.meta.url), "utf8");
    const block = sql.match(/-- \[raffle-short-name\][\s\S]*?-- \[\/raffle-short-name\]/);
    assert.ok(block, "the migration marks the raffle_short_name block");
    db = await PGlite.create();
    await db.exec(`create schema private; ${block[0]}`);
  });
  after(() => db?.close());

  const short = async (name) => (await db.query("select private.raffle_short_name($1) as n", [name])).rows[0].n;

  const cases = [
    ["Alexander Villagomez", "Alexander V."],
    ["alex villagomez", "alex V."],
    ["Mary Jane Watson", "Mary W."],
    ["  bea   de la cruz  ", "bea C."],
    ["Ann Smith-Jones", "Ann S."],
    ["Ann (Smith)", "Ann S."],
    ["Martin Luther King Jr.", "Martin K."],
    ["Henry Ford III", "Henry F."],
    ["Joe Jr", "Joe J."], // two words: "Jr" is the last name
    ["Cher", "Cher"],
    ["Prince 2", "Prince"], // no letter to use as an initial
    ["", "Member"],
    ["   ", "Member"],
    [null, "Member"],
    [`${"A".repeat(40)} B`, `${"A".repeat(30)} B.`],
  ];
  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} → ${JSON.stringify(expected)}`, async () => assert.equal(await short(input), expected));
  }
  it("never shows more than the first name and an initial", async () => {
    const n = await short("Alexander Middle Villagomez");
    assert.equal(n, "Alexander V.");
    assert.doesNotMatch(n, /Villagomez|Middle/);
  });
});

describe("wheel names", () => {
  it("tidies spaces", () => assert.equal(cleanWheelName("  Robux \t gift   card "), "Robux gift card"));
  it("needs a name", () => assert.notEqual(wheelNameError(""), null));
  it(`allows up to ${WHEEL_NAME_MAX} characters`, () => {
    assert.equal(wheelNameError("x".repeat(WHEEL_NAME_MAX)), null);
    assert.notEqual(wheelNameError("x".repeat(WHEEL_NAME_MAX + 1)), null);
  });
  it("refuses control characters", () => assert.notEqual(wheelNameError("a\u0007b"), null));
});

describe("the wheel lands on the winner", () => {
  for (const count of [1, 2, 3, 7, 12, 30]) {
    it(`${count} slices, every winner, any starting angle and jitter`, () => {
      for (let index = 0; index < count; index++) {
        for (const from of [0, 17, 359, 2160 + 123.4]) {
          for (const jitter of [-0.5, -0.2, 0, 0.3, 0.5, 9]) {
            const to = wheelTarget(from, index, count, 6, jitter);
            assert.equal(sliceAtPointer(to, count), index, `from ${from}, jitter ${jitter}`);
            assert.ok(to >= from + 6 * 360 && to < from + 7 * 360, "always spins forward at least 6 turns");
          }
        }
      }
    });
  }
});

describe("the reel stops on the winner", () => {
  it("puts the winner at winnerAt, with names after it", () => {
    const { items, winnerAt } = reelStrip(["Ann S.", "Bo T.", "Cy U."], "Bo T.", 40, () => 0.99);
    assert.equal(winnerAt, 40);
    assert.equal(items[winnerAt], "Bo T.");
    assert.equal(items.length, 43);
    assert.ok(items.every((n) => ["Ann S.", "Bo T.", "Cy U."].includes(n)));
  });
  it("works with only the winner", () => {
    const { items, winnerAt } = reelStrip([], "Solo S.", 5);
    assert.deepEqual(items, Array(8).fill("Solo S."));
    assert.equal(winnerAt, 5);
  });
});
