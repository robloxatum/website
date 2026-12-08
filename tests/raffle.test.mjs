// Raffle: the "First L." name rule (the real SQL function, run in PGlite),
// wheel names, and the wheel/reel landing on the winner. Run: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import {
  cleanWheelName,
  EPIC_HOLD_BEFORE,
  EPIC_SPIN,
  EPIC_SPIN_MS,
  EPIC_TICKS_PER_S,
  epicSpinAt,
  epicTicker,
  epicWheelJitter,
  reelStrip,
  sliceAtPointer,
  wheelNameError,
  wheelTarget,
  WHEEL_NAME_MAX,
} from "../src/lib/raffle.ts";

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

describe("the Epic spin", () => {
  const holdAt = EPIC_SPIN.fastMs + EPIC_SPIN.crawlMs + EPIC_SPIN.holdMs / 2;

  for (const count of [1, 2, 3, 8, 12, 30]) {
    it(`${count} slices: lands on the winner, near-stops on the name before, never goes backwards`, () => {
      for (let index = 0; index < count; index++) {
        for (const from of [0, 17, 2160 + 123.4]) {
          for (const jitter of [-0.5, 0, 0.5]) {
            const slice = 360 / count;
            const to = wheelTarget(from, index, count, 10, jitter);
            const into = to / slice - Math.floor(to / slice);
            const rot = (t) => from + epicSpinAt(t, (to - from) / slice, into).pos * slice;
            assert.equal(rot(0), from);
            assert.ok(Math.abs(rot(EPIC_SPIN_MS) - to) < 1e-6, "ends exactly where the server's winner is");
            assert.equal(sliceAtPointer(rot(EPIC_SPIN_MS + 500), count), index);
            assert.equal(sliceAtPointer(rot(holdAt), count), (index + 1) % count, "the near-stop is on the name before the winner");
            let last = -Infinity;
            for (let t = 0; t <= EPIC_SPIN_MS; t += 10) {
              const r = rot(t);
              assert.ok(r >= last - 1e-9, `forwards at ${t}ms`);
              last = r;
            }
          }
        }
      }
    });
  }

  it("is fast at the start and crawls past the last few names", () => {
    const distance = 300; // 30 slices, 10 turns
    const start = epicSpinAt(0, distance, 0.5);
    assert.ok(start.speed > 100, `full speed: ${start.speed} slots/s`);
    // The last 3 slots before the near-stop take more than a second and a half.
    const hold = distance - 0.5 - EPIC_HOLD_BEFORE;
    let t = 0;
    while (epicSpinAt(t, distance, 0.5).pos < hold - 3) t += 10;
    assert.ok(EPIC_SPIN.fastMs + EPIC_SPIN.crawlMs - t > 1500, `crawl took ${EPIC_SPIN.fastMs + EPIC_SPIN.crawlMs - t}ms`);
  });

  it("reel: stops on row winnerAt, the row before it during the near-stop", () => {
    const { winnerAt } = reelStrip(["A B."], "A B.", 70);
    const distance = winnerAt - 2; // the middle of five rows
    const middle = (t) => Math.floor(epicSpinAt(t, distance, 0.5).pos + 0.5) + 2;
    assert.equal(middle(EPIC_SPIN_MS), winnerAt);
    assert.equal(middle(holdAt), winnerAt - 1);
  });
});

describe("the Epic ticks come from the rotation", () => {
  // Runs the spin frame by frame like the page does (the same position draws
  // the wheel and feeds the ticker), then the landing at EPIC_SPIN_MS.
  function spin({ fps, distance, into, offset, crawl }) {
    const ticker = epicTicker(offset);
    const ticks = [];
    for (let t = 0; t < EPIC_SPIN_MS; t += 1000 / fps) ticks.push(...ticker(t, epicSpinAt(t, distance, into, crawl).pos));
    ticks.push(...ticker(EPIC_SPIN_MS, distance));
    return ticks;
  }
  const speedAt = (c, t) => epicSpinAt(t, c.distance, c.into, c.crawl).speed;
  const posAt = (c, t) => c.offset + epicSpinAt(t, c.distance, c.into, c.crawl).pos;

  // A 12-name wheel (as the page sets it up), a 30-name one, a 2-name one, and the reel.
  function wheelCase(count, index, from) {
    const slice = 360 / count;
    const to = wheelTarget(from, index, count, 10, epicWheelJitter(count, 0.5));
    return { name: `${count}-name wheel`, count, index, slice, from, to, distance: (to - from) / slice, into: to / slice - Math.floor(to / slice), offset: from / slice, crawl: Math.min(4, 160 / slice) };
  }
  const cases = [wheelCase(12, 7, 33), wheelCase(30, 0, 0), wheelCase(2, 1, 95)];
  const reel = { name: "reel", distance: reelStrip(["A B."], "A B.", 70).winnerAt - 2, into: 0.5, offset: 0, crawl: 4 };

  for (const c of [...cases, reel]) {
    for (const fps of [30, 60, 144]) {
      it(`${c.name} at ${fps} fps: a tick at each boundary crossing, further apart as it slows`, () => {
        const ticks = spin({ fps, ...c });
        assert.ok(ticks.length > 20, `${ticks.length} ticks`);
        assert.ok(ticks[0] >= 0, "nothing before the wheel moves");
        for (const t of ticks) {
          const x = posAt(c, t);
          assert.ok(Math.abs(x - Math.round(x)) < 0.01, `the tick at ${t.toFixed(1)}ms is on a boundary (${x})`);
        }
        // Never more than the cap in any second.
        for (let i = 0; i + EPIC_TICKS_PER_S + 1 < ticks.length; i++) {
          assert.ok(ticks[i + EPIC_TICKS_PER_S + 1] - ticks[i] > 1000, `over ${EPIC_TICKS_PER_S} a second at ${ticks[i]}ms`);
        }
        // Once boundaries pass slower than the cap, every one ticks, each
        // further apart than the one before.
        const slow = ticks.findIndex((t) => speedAt(c, t) < EPIC_TICKS_PER_S * 0.9);
        assert.ok(slow >= 0);
        let crossings = 0;
        for (let k = Math.floor(posAt(c, ticks[slow]) + 0.5); k <= Math.floor(posAt(c, EPIC_SPIN_MS) + 1e-9); k++) crossings++;
        assert.equal(ticks.length - slow, crossings, "every boundary ticks once it's slow");
        for (let i = slow + 2; i < ticks.length; i++) {
          const gap = ticks[i] - ticks[i - 1];
          const before = ticks[i - 1] - ticks[i - 2];
          assert.ok(gap >= before - 0.5, `gap ${gap.toFixed(1)}ms after ${before.toFixed(1)}ms at ${ticks[i].toFixed(0)}ms`);
        }
        // Fast spin, fast ticks; the crawl, single well-spaced ticks.
        if (speedAt(c, 0) > EPIC_TICKS_PER_S) assert.ok(ticks.filter((t) => t < 1000).length >= 20, "a rattle at full speed");
        const crawlTicks = ticks.filter((t) => t > EPIC_SPIN.fastMs);
        for (let i = 1; i < crawlTicks.length; i++) assert.ok(crawlTicks[i] - crawlTicks[i - 1] > 150, "the crawl's ticks are clearly apart");

        const last = ticks.at(-1);
        if (c.count) {
          // Wheel: the last tick is the winner's edge reaching the pointer, and
          // the wheel stops just after, on the winner.
          assert.ok(EPIC_SPIN_MS - last >= 0 && EPIC_SPIN_MS - last <= EPIC_SPIN.settleMs + 1000 / fps, `last tick ${EPIC_SPIN_MS - last}ms before it stops`);
          assert.equal(Math.round(posAt(c, last)), Math.floor(c.to / c.slice), "the last boundary is the winner's edge");
          assert.equal(sliceAtPointer(c.to, c.count), c.index);
        } else {
          // Reel: the last tick is the winner's name reaching the marker, as it stops.
          assert.ok(Math.abs(last - EPIC_SPIN_MS) < 1e-6, `last tick at ${last}ms`);
        }
      });
    }
  }

  it("the tick times don't depend on the frame rate (once slow enough to tick every boundary)", () => {
    for (const c of [...cases, reel]) {
      const late = (fps) => spin({ fps, ...c }).filter((t) => t > EPIC_SPIN.fastMs);
      const [a, b] = [late(30), late(144)];
      assert.equal(a.length, b.length, c.name);
      a.forEach((t, i) => assert.ok(Math.abs(t - b[i]) < 3, `${c.name}: ${t} vs ${b[i]}`));
    }
  });

  it("an Epic wheel stops just inside the winner's slice, about 7° in", () => {
    for (const count of [1, 2, 3, 8, 12, 30]) {
      for (const r of [0, 0.5, 1]) {
        const slice = 360 / count;
        const to = wheelTarget(0, 0, count, 10, epicWheelJitter(count, r));
        const into = to / slice - Math.floor(to / slice);
        assert.ok(into >= 0.159 && into <= 0.421, `${count}: ${into}`);
        assert.equal(sliceAtPointer(to, count), 0);
      }
    }
  });
});
