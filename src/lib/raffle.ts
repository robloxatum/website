// Raffle ("spin the wheel") pieces with no server dependencies. The database
// decides who is entered and who wins (supabase/migrations/20261214000000_raffle.sql);
// this file only tidies wheel names and works out the animation to a result.
// No runtime imports: the unit tests run this file directly with Node.

/** Keep in step with raffle_wheels_name_check. */
export const WHEEL_NAME_MAX = 60;

/** More entrants than this and the wheel becomes a scrolling name reel. */
export const WHEEL_MAX_SLICES = 30;

/** Someone on the wheel: id and "First L." only. */
export type Entrant = { user_id: string; name: string };

/** What a draw returns: the recorded draw, the winner's id and "First L.". */
export type DrawResult = { draw_id: string; user_id: string; name: string };

/** Trims and collapses spaces (the database does the same). */
export function cleanWheelName(raw: unknown): string {
  return String(raw ?? "").trim().replace(/\s+/g, " ");
}

/** Error message for a cleaned wheel name, or null if it's fine. */
export function wheelNameError(name: string): string | null {
  if (!name) return "Give the wheel a name, like “Robux gift card”.";
  if (name.length > WHEEL_NAME_MAX) return `Wheel names are up to ${WHEEL_NAME_MAX} characters.`;
  if (/[\u0000-\u001f\u007f]/.test(name)) return "Wheel names can't contain control characters.";
  return null;
}

/**
 * The wheel's rotation (degrees, clockwise, only ever growing) that puts the
 * middle of slice `index` of `count` under the pointer at the top, after at
 * least `turns` full turns from `from`. `jitter` (-0.5 to 0.5) lands it off
 * centre within the slice, so it doesn't look rigged; it never crosses into a
 * neighbouring slice.
 */
export function wheelTarget(from: number, index: number, count: number, turns = 6, jitter = 0): number {
  const slice = 360 / count;
  const at = (index + 0.5 + Math.max(-0.5, Math.min(0.5, jitter)) * 0.7) * slice;
  const delta = (((-at - from) % 360) + 360) % 360;
  return from + turns * 360 + delta;
}

/** Which slice is under the pointer at `rotation` (for checking wheelTarget). */
export function sliceAtPointer(rotation: number, count: number): number {
  const at = (((-rotation) % 360) + 360) % 360;
  return Math.floor(at / (360 / count)) % count;
}

/**
 * The names for the scrolling reel: `length` names picked from the entrants,
 * then the winner, then two more so the reel doesn't end at the winner. The
 * filler is only for show; the winner is the one the server drew.
 */
export function reelStrip(names: string[], winner: string, length = 40, rand: () => number = Math.random) {
  const pool = names.length ? names : [winner];
  const pick = () => pool[Math.floor(rand() * pool.length) % pool.length];
  const items = Array.from({ length }, pick);
  items.push(winner, pick(), pick());
  return { items, winnerAt: length };
}

/**
 * "Epic" spin timing (ms): fast and slowing, a slow-motion crawl past the last
 * few names, a near-stop on the name before the winner that holds and then
 * tips over the edge, and a quick settle just inside the winner's slot (so the
 * last tick, at that edge, is where the wheel stops).
 */
export const EPIC_SPIN = { fastMs: 4300, crawlMs: 2500, holdMs: 1050, settleMs: 150 } as const;
export const EPIC_SPIN_MS = EPIC_SPIN.fastMs + EPIC_SPIN.crawlMs + EPIC_SPIN.holdMs + EPIC_SPIN.settleMs;

/** How far before the winner's slot the near-stop is (in slots). */
export const EPIC_HOLD_BEFORE = 0.2;

/**
 * Where an Epic spin is `t` ms in: `pos` slots (wheel slices or reel rows) from
 * the start and `speed` in slots per second. It covers `distance` slots and
 * ends `into` slots (0 to 1) past the edge of the winner's slot. The last
 * `crawl` slots before the near-stop are the slow-motion crawl. Only for show:
 * where it ends is set by the caller from the server's winner.
 */
export function epicSpinAt(t: number, distance: number, into: number, crawl = 4): { pos: number; speed: number } {
  const { fastMs, crawlMs, holdMs, settleMs } = EPIC_SPIN;
  const edge = Math.max(0, distance - into);
  const hold = Math.max(0, edge - EPIC_HOLD_BEFORE);
  const k = Math.min(crawl, hold * 0.25);
  const fast = hold - k;
  const t1 = fastMs / 1000;
  const t2 = crawlMs / 1000;
  const t3 = holdMs / 1000;
  const t4 = settleMs / 1000;
  // Speed into the crawl: an ease-out over the crawl's slots, or slower if the
  // fast part is too short to get down to it.
  const v1 = Math.min((2 * k) / t2, fast / t1);
  const v0 = (2 * fast) / t1 - v1;
  const s = Math.max(0, t) / 1000;
  if (s < t1) {
    const a = (v0 - v1) / t1;
    return { pos: v0 * s - 0.5 * a * s * s, speed: v0 - a * s };
  }
  if (s < t1 + t2) {
    // Cubic from speed v1 to a stop, never going backwards.
    const u = (s - t1) / t2;
    const m = k > 0 ? (v1 * t2) / k : 0;
    const h = m * (u ** 3 - 2 * u * u + u) + (3 * u * u - 2 * u ** 3);
    const dh = m * (3 * u * u - 4 * u + 1) + (6 * u - 6 * u * u);
    return { pos: fast + k * h, speed: k > 0 ? (k * dh) / t2 : 0 };
  }
  // It crosses the winner's edge at speed vc, then stops `into` past it in t4.
  const vc = (2 * (distance - edge)) / t4;
  const g = edge - hold;
  if (s < t1 + t2 + t3) {
    // The near-stop: barely moving, then it tips over the edge (u^p reaches
    // the edge at exactly speed vc).
    const u = (s - t1 - t2) / t3;
    const p = g > 1e-9 ? Math.max(2, (vc * t3) / g) : 2;
    return { pos: hold + g * u ** p, speed: (g * p * u ** (p - 1)) / t3 };
  }
  if (s < t1 + t2 + t3 + t4) {
    const r = s - t1 - t2 - t3;
    return { pos: edge + vc * r - (0.5 * vc * r * r) / t4, speed: vc - (vc * r) / t4 };
  }
  return { pos: distance, speed: 0 };
}

/**
 * Where in the winner's slice an Epic wheel stops (as wheelTarget's jitter):
 * just past its edge, about 7° in (0.16 to 0.42 of a slice), so the wheel
 * stops right after the last tick yet clearly on the winner. `r` 0 to 1.
 */
export function epicWheelJitter(count: number, r = Math.random()): number {
  const into = Math.max(0.16, Math.min(0.42, (7 * count) / 360 + 0.06 * r));
  return (0.5 - into) / 0.7;
}

/** At most this many ticks a second: faster than that they're a rattle. */
export const EPIC_TICKS_PER_S = 25;

/**
 * The wheel/reel ticks, worked out from where it is drawn each frame: one tick
 * each time a slot boundary (`offset + pos` reaching a whole number) passes the
 * pointer, timed where it crossed between the two frames. When boundaries pass
 * faster than `maxPerS` a second, only some of them tick (still always on a
 * real crossing), about `maxPerS` a second. Call the returned function with
 * each frame's time (ms) and position; it returns the times (ms) of the ticks
 * since the last call.
 */
export function epicTicker(offset: number, maxPerS = EPIC_TICKS_PER_S) {
  let prev: { t: number; pos: number } | null = null;
  let credit = 1;
  let last = -Infinity;
  // Never two clicks closer than half the rattle's gap.
  const minGap = 500 / maxPerS;
  return (t: number, pos: number): number[] => {
    const out: number[] = [];
    if (prev && pos > prev.pos) {
      const a = offset + prev.pos;
      const b = offset + pos;
      const dt = t - prev.t;
      const rate = dt > 0 ? ((pos - prev.pos) * 1000) / dt : Infinity;
      const share = Math.min(1, maxPerS / rate);
      for (let k = Math.floor(a) + 1; k <= Math.floor(b); k++) {
        const at = prev.t + ((k - a) / (b - a)) * dt;
        credit = Math.min(2, credit + share);
        if (credit >= 1 && at - last >= minGap) {
          credit -= 1;
          last = at;
          out.push(at);
        }
      }
    }
    if (!prev || pos >= prev.pos) prev = { t, pos };
    return out;
  };
}
