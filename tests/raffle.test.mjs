// Raffle: the "First L." name rule (the real SQL function, run in PGlite),
// wheel names, and the wheel/reel landing on the winner. Run: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import {
  cleanWheelName,
  EPIC_ENDINGS,
  EPIC_FAKEOUT_GAP,
  EPIC_HOLD_BEFORE,
  EPIC_SPIN,
  EPIC_SPIN_MS,
  EPIC_TICKS_PER_S,
  epicEndingInto,
  epicSpinCurve,
  epicTicker,
  epicWheelTo,
  includesText,
  pickEpicEnding,
  sliceAtPointer,
  wheelBlur,
  wheelColorIndex,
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

const ENDINGS = ["nearmiss", "clean", "fakeout", "bounce"];

// An Epic wheel spin set up the way the page does it (RaffleClient, EpicShow).
function epicWheel({ count, index, from, ending, r = 0.5 }) {
  const slice = 360 / count;
  const to = epicWheelTo(from, index, count, 10, epicEndingInto(ending, count, r));
  const distance = (to - from) / slice;
  const into = to / slice - Math.floor(to / slice);
  const crawl = Math.min(4, 160 / slice);
  const curve = epicSpinCurve(distance, into, crawl, ending);
  return { count, index, from, slice, to, distance, into, crawl, ending, curve, offset: from / slice, rot: (t) => from + curve(t).pos * slice };
}

describe("Epic endings", () => {
  it("are picked at random: near-miss 35%, clean 35%, fake-out 20%, bounce 10%", () => {
    assert.deepEqual(EPIC_ENDINGS.map(([e]) => e), ENDINGS);
    assert.equal(pickEpicEnding(0), "nearmiss");
    assert.equal(pickEpicEnding(0.3499), "nearmiss");
    assert.equal(pickEpicEnding(0.35), "clean");
    assert.equal(pickEpicEnding(0.6999), "clean");
    assert.equal(pickEpicEnding(0.7), "fakeout");
    assert.equal(pickEpicEnding(0.8999), "fakeout");
    assert.equal(pickEpicEnding(0.9), "bounce");
    assert.equal(pickEpicEnding(0.9999), "bounce");
    const n = 10_000;
    const seen = Object.fromEntries(ENDINGS.map((e) => [e, 0]));
    for (let i = 0; i < n; i++) seen[pickEpicEnding((i + 0.5) / n)]++;
    assert.deepEqual(seen, { nearmiss: 3500, clean: 3500, fakeout: 2000, bounce: 1000 });
  });

  it("epicWheelTo stops on slice `index`, `into` of the way in", () => {
    for (const count of [1, 2, 3, 12, 30, 60, 400]) {
      for (const into of [0.16, 0.5, 0.88]) {
        for (const index of [0, Math.floor(count / 2), count - 1]) {
          const slice = 360 / count;
          const to = epicWheelTo(123.4, index, count, 10, into);
          assert.ok(to >= 123.4 + 3600 && to < 123.4 + 3960);
          assert.equal(sliceAtPointer(to, count), index);
          assert.ok(Math.abs(to / slice - Math.floor(to / slice) - into) < 1e-9);
        }
      }
    }
  });

  for (const ending of ENDINGS) {
    it(`${ending}: lands exactly on the winner for any number of names`, () => {
      for (const count of [1, 2, 3, 8, 12, 30, 31, 60, 150, 400]) {
        for (const index of [...new Set([0, Math.floor(count / 2), count - 1])]) {
          for (const from of [0, 17, 2160 + 123.4]) {
            for (const r of [0, 0.5, 1]) {
              const w = epicWheel({ count, index, from, ending, r });
              const where = `${count} names, slice ${index}, from ${from}, r ${r}`;
              assert.equal(w.rot(0), from);
              assert.ok(Math.abs(w.rot(EPIC_SPIN_MS) - w.to) < 1e-6, `ends where the server's winner is (${where})`);
              assert.equal(sliceAtPointer(w.rot(EPIC_SPIN_MS + 500), count), index);
              const next = (index - 1 + count) % count; // the slice after the winner
              // Forwards all the way, except the last rock back (fake-out, bounce).
              const backFrom = ending === "fakeout" ? EPIC_SPIN_MS - EPIC_SPIN.settleMs : ending === "bounce" ? EPIC_SPIN_MS - 280 : EPIC_SPIN_MS;
              let last = -Infinity;
              for (let t = 0; t <= backFrom; t += 5) {
                const x = w.rot(t);
                assert.ok(x >= last - 1e-9, `forwards at ${t}ms (${where})`);
                last = x;
              }
              for (let t = backFrom; t <= EPIC_SPIN_MS; t += 5) assert.ok(w.rot(t) >= w.to - 1e-9, `never back past the winner (${where})`);
              if (ending === "nearmiss") {
                const holdAt = EPIC_SPIN.fastMs + EPIC_SPIN.crawlMs + EPIC_SPIN.holdMs / 2;
                assert.equal(sliceAtPointer(w.rot(holdAt), count), (index + 1) % count, `holds on the name before (${where})`);
              }
              if (ending === "fakeout") {
                // Right up against the next slice, still on the winner.
                const t = EPIC_SPIN_MS - EPIC_SPIN.settleMs;
                const pos = w.curve(t).pos + w.offset;
                assert.equal(sliceAtPointer(w.rot(t), count), index, where);
                assert.ok(Math.ceil(pos) - pos <= EPIC_FAKEOUT_GAP + 1e-9, `against the next edge (${where})`);
              }
              if (ending === "bounce") {
                assert.equal(sliceAtPointer(w.rot(EPIC_SPIN_MS - 280), count), next, `over into the next slice (${where})`);
              }
            }
          }
        }
      }
    });
  }

  it("is fast at the start", () => {
    for (const ending of ENDINGS) {
      const w = epicWheel({ count: 30, index: 3, from: 0, ending });
      assert.ok(w.curve(0).speed > 100, `${ending}: ${w.curve(0).speed} slots/s`);
    }
  });

  it("near-miss: crawls past the last few names", () => {
    const w = epicWheel({ count: 30, index: 3, from: 0, ending: "nearmiss" });
    const hold = w.distance - w.into - EPIC_HOLD_BEFORE;
    let t = 0;
    while (w.curve(t).pos < hold - 3) t += 10;
    assert.ok(EPIC_SPIN.fastMs + EPIC_SPIN.crawlMs - t > 1500, `crawl took ${EPIC_SPIN.fastMs + EPIC_SPIN.crawlMs - t}ms`);
  });
});

describe("the Epic ticks come from the rotation", () => {
  // Runs the spin frame by frame like the page does (the same position draws
  // the wheel and feeds the ticker), then the landing at EPIC_SPIN_MS.
  function spin(w, fps) {
    const ticker = epicTicker(w.offset);
    const ticks = [];
    for (let t = 0; t < EPIC_SPIN_MS; t += 1000 / fps) ticks.push(...ticker(t, w.curve(t).pos));
    ticks.push(...ticker(EPIC_SPIN_MS, w.distance));
    return ticks;
  }
  const x = (w, t) => w.offset + w.curve(t).pos;
  // Every edge the pointer passes (either way) after time t, from the curve itself.
  function crossings(w, t) {
    let n = 0;
    let prev = Math.floor(x(w, t));
    for (let s = t + 0.25; s <= EPIC_SPIN_MS; s += 0.25) {
      const f = Math.floor(x(w, s));
      n += Math.abs(f - prev);
      prev = f;
    }
    return n;
  }
  const cases = [
    { count: 12, index: 7, from: 33 },
    { count: 60, index: 41, from: 0 },
    { count: 2, index: 1, from: 95 },
    { count: 400, index: 250, from: 10 },
  ];

  for (const ending of ENDINGS) {
    for (const c of cases) {
      for (const fps of [30, 60, 144]) {
        it(`${ending}, ${c.count} names, ${fps} fps: a tick per edge, further apart as it slows, the last as it lands`, () => {
          const w = epicWheel({ ...c, ending });
          const ticks = spin(w, fps);
          assert.ok(ticks.length >= 10, `${ticks.length} ticks`);
          assert.ok(ticks[0] >= 0, "nothing before the wheel moves");
          const winnerEdge = Math.floor(w.to / w.slice); // the edge it comes in by
          const lastEdge = ending === "fakeout" || ending === "bounce" ? winnerEdge + 1 : winnerEdge;
          // Each tick is an edge at the pointer (the fake-out's last: pressed against one).
          ticks.forEach((t, i) => {
            const p = x(w, t);
            const off = Math.abs(p - Math.round(p));
            if (ending === "fakeout" && i === ticks.length - 1) {
              assert.ok(off < EPIC_FAKEOUT_GAP + 0.01, `the fake-out presses on the edge (${p})`);
            } else {
              // Timed between two drawn frames: within a tenth of a frame of the
              // curve reaching the edge (at full speed one passes every ms or so).
              const ms = (off / Math.max(1e-9, Math.abs(w.curve(t).speed))) * 1000;
              assert.ok(off < 0.01 || ms < Math.max(1, 100 / fps), `the tick at ${t.toFixed(1)}ms is on an edge (${p}, ${ms.toFixed(2)}ms off)`);
            }
          });
          // Never more than the cap in any second.
          for (let i = 0; i + EPIC_TICKS_PER_S + 1 < ticks.length; i++) {
            assert.ok(ticks[i + EPIC_TICKS_PER_S + 1] - ticks[i] > 1000, `over ${EPIC_TICKS_PER_S} a second at ${ticks[i]}ms`);
          }
          if (w.curve(0).speed > EPIC_TICKS_PER_S) assert.ok(ticks.filter((t) => t < 1000).length >= 20, "a rattle at full speed");
          // Once edges pass slower than the cap, every one ticks...
          // (Slow for the whole frame before the tick: the cap goes by each frame's average speed.)
          const slow = ticks.findIndex((t) => Math.abs(w.curve(t - 1000 / fps).speed) < EPIC_TICKS_PER_S * 0.9);
          assert.ok(slow >= 0);
          const expected = crossings(w, ticks[slow] - 0.5) + (ending === "fakeout" ? 1 : 0);
          assert.equal(ticks.length - slow, expected, "every edge ticks once it's slow");
          // ...each further apart than the one before (up to the final rock back),
          const rocks = ending === "fakeout" || ending === "bounce" ? 1 : 0;
          for (let i = slow + 2; i < ticks.length - rocks; i++) {
            const gap = ticks[i] - ticks[i - 1];
            const before = ticks[i - 1] - ticks[i - 2];
            assert.ok(gap >= before - 0.5, `gap ${gap.toFixed(1)}ms after ${before.toFixed(1)}ms at ${ticks[i].toFixed(0)}ms`);
          }
          // ...and the last few are single, clearly spaced ticks.
          for (let i = ticks.length - 3; i < ticks.length; i++) assert.ok(ticks[i] - ticks[i - 1] > 120, `last ticks ${ticks.slice(-4).map((t) => t.toFixed(0))}`);
          // The last tick is the wheel coming to rest on the winner.
          const last = ticks.at(-1);
          assert.ok(EPIC_SPIN_MS - last >= 0 && EPIC_SPIN_MS - last <= EPIC_SPIN.settleMs + 1000 / fps, `last tick ${(EPIC_SPIN_MS - last).toFixed(0)}ms before it stops`);
          assert.equal(Math.round(x(w, last)), lastEdge, "the last edge is the winner's");
          assert.equal(sliceAtPointer(w.to, w.count), w.index);
        });
      }
    }
  }

  it("the tick times don't depend on the frame rate (once slow enough to tick every edge)", () => {
    for (const ending of ENDINGS) {
      for (const c of cases) {
        const w = epicWheel({ ...c, ending });
        const late = (fps) => spin(w, fps).filter((t) => w.curve(t).speed < EPIC_TICKS_PER_S * 0.8 && t > EPIC_SPIN.fastMs);
        const [a, b] = [late(30), late(144)];
        assert.equal(a.length, b.length, `${ending} ${c.count}`);
        // The fake-out's press is found on the frame it turns back: within a frame.
        a.forEach((t, i) => assert.ok(Math.abs(t - b[i]) < (ending === "fakeout" && i === a.length - 1 ? 34 : 3), `${ending} ${c.count}: ${t} vs ${b[i]}`));
      }
    }
  });
});

describe("wheel colors and blur", () => {
  it("four colors in order; two slices of the same color never touch, the last and first included", () => {
    for (let n = 2; n <= 400; n++) {
      const c = Array.from({ length: n }, (_, i) => wheelColorIndex(i, n));
      for (let i = 0; i < n; i++) {
        assert.ok(c[i] >= 0 && c[i] <= 3);
        assert.notEqual(c[i], c[(i + 1) % n], `${n} slices: ${i} and ${(i + 1) % n}`);
      }
      // In order, except (at most) the last slice.
      for (let i = 0; i < n - 1; i++) assert.equal(c[i], i % 4);
    }
  });

  it("the wheel fades to one color before its slices could strobe", () => {
    for (const n of [2, 3, 8, 12, 30, 31, 60, 150, 400]) {
      const slice = 360 / n;
      const perFrame = (slices) => slices * slice * 60; // degrees a second, at 60 fps
      assert.equal(wheelBlur(perFrame(0.15), n), 0, `${n}: sharp when slow`);
      assert.ok(wheelBlur(perFrame(0.5), n) >= 0.45, `${n}: mostly blurred at half a slice a frame`);
      assert.equal(wheelBlur(perFrame(0.8), n), 0.97, `${n}: fully blurred by four fifths of a slice a frame`);
      assert.equal(wheelBlur(-perFrame(3), n), 0.97, `${n}: either way round`);
      for (let v = 0; v < perFrame(2); v += slice) assert.ok(wheelBlur(v + slice, n) >= wheelBlur(v, n), "never less blur when faster");
    }
  });
});

describe("who a wheel includes, in words", () => {
  const say = (c, d, o) => includesText({ include_committee: c, include_directors: d, include_officers: o });
  it("names each group that's in, and says nothing when it's members only", () => {
    assert.equal(say(false, false, false), null);
    assert.equal(say(true, false, false), "Includes committee members");
    assert.equal(say(false, true, false), "Includes directors");
    assert.equal(say(false, false, true), "Includes officers");
    assert.equal(say(true, true, false), "Includes committee members and directors");
    assert.equal(say(true, true, true), "Includes committee members, directors and officers");
  });
});

describe("the Epic spin's recorded sounds", () => {
  const credits = readFileSync(new URL("../public/sounds/CREDITS.md", import.meta.url), "utf8");
  for (const file of ["drumroll.mp3", "whoosh.mp3", "big-hit.mp3", "cheer.mp3"]) {
    it(`${file}: there, small, credited and CC0`, () => {
      const bytes = readFileSync(new URL(`../public/sounds/${file}`, import.meta.url));
      assert.ok(bytes.length > 1000 && bytes.length <= 200 * 1024, `${file} is ${bytes.length} bytes`);
      // An MP3: an ID3 tag or an MPEG frame sync at the start.
      assert.ok(bytes.subarray(0, 3).toString() === "ID3" || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0), `${file} is an MP3`);
      const row = credits.split("\n").find((l) => l.startsWith(`| \`${file}\``));
      assert.ok(row, `${file} is in CREDITS.md`);
      assert.match(row, /https:\/\/freesound\.org\/people\/[^/]+\/sounds\/\d+\//);
      assert.match(row, /\| CC0 1\.0 \|$/);
    });
  }
});
