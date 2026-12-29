import assert from "node:assert/strict";
import { test } from "node:test";
import { reconnectAfterMs, SPREAD_MS } from "../src/lib/supabase/reconnect.ts";

test("100 phones back at once don't connect in the same second", () => {
  const waits = Array.from({ length: 100 }, (_, i) => reconnectAfterMs(1, () => i / 100));
  const busiest = Math.max(...waits.map((t) => waits.filter((w) => w >= t && w < t + 1000).length));
  assert.ok(busiest <= 20, `${busiest} in one second`);
});

test("later tries wait longer, and never without end", () => {
  const none = () => 0;
  assert.deepEqual([1, 2, 3, 4, 50].map((n) => reconnectAfterMs(n, none)), [500, 2000, 5000, 10000, 10000]);
  assert.ok(reconnectAfterMs(50, () => 1) <= 10000 + SPREAD_MS);
});
