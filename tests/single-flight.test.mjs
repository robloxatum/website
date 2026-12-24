// One re-read at a time, plus one more for everything that changed meanwhile.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { singleFlight } from "../src/lib/single-flight.ts";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe("singleFlight", () => {
  it("a burst: one read now, one after it, and both are used", async () => {
    let value = 0, reads = 0, active = 0, most = 0;
    const seen = [];
    const refresh = singleFlight(async (isNewest) => {
      reads++;
      most = Math.max(most, ++active);
      const read = value;
      await sleep(10);
      active--;
      if (isNewest()) seen.push(read);
    });
    const all = [];
    for (let i = 1; i <= 30; i++) {
      value = i;
      all.push(refresh());
    }
    await Promise.all(all);
    assert.equal(reads, 2);
    assert.equal(most, 1);
    assert.deepEqual(seen, [1, 30]); // the last change is always read
  });
  it("steady changes never starve the screen", async () => {
    let shown = 0;
    const refresh = singleFlight(async (isNewest) => {
      await sleep(20);
      if (isNewest()) shown++;
    });
    for (let i = 0; i < 20; i++) {
      void refresh(); // a change every 10 ms, reads take 20 ms
      await sleep(10);
    }
    assert.ok(shown >= 4, `shown ${shown} times`);
  });
  it("awaiting a refresh sees your own change, even if a read was already running", async () => {
    let db = "before", screen = "";
    const refresh = singleFlight(async () => {
      const read = db;
      await sleep(10);
      screen = read;
    });
    void refresh();
    db = "after";
    await refresh();
    assert.equal(screen, "after");
  });
  it("an error or a stuck read doesn't stop later ones, and a late one can't put back old data", async () => {
    let call = 0;
    const applied = [];
    const refresh = singleFlight(async (isNewest) => {
      const mine = ++call;
      if (mine === 1) throw new Error("offline");
      if (mine === 2) await sleep(60); // stuck
      if (isNewest()) applied.push(mine);
    }, 20);
    await refresh();
    void refresh();
    await refresh();
    assert.deepEqual(applied, [3]);
    await sleep(60);
    assert.deepEqual(applied, [3]);
  });
});
