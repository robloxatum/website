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
 * few names, a near-stop on the name before the winner, then a click over.
 */
export const EPIC_SPIN = { fastMs: 4300, crawlMs: 2500, holdMs: 350, clickMs: 850 } as const;
export const EPIC_SPIN_MS = EPIC_SPIN.fastMs + EPIC_SPIN.crawlMs + EPIC_SPIN.holdMs + EPIC_SPIN.clickMs;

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
  const { fastMs, crawlMs, holdMs, clickMs } = EPIC_SPIN;
  const hold = Math.max(0, distance - into - EPIC_HOLD_BEFORE);
  const k = Math.min(crawl, hold * 0.25);
  const fast = hold - k;
  const t1 = fastMs / 1000;
  const t2 = crawlMs / 1000;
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
  const click = (holdMs + clickMs) / 1000;
  if (s < t1 + t2 + holdMs / 1000) return { pos: hold, speed: 0 };
  if (s < t1 + t2 + click) {
    const u = (s - t1 - t2 - holdMs / 1000) / (clickMs / 1000);
    const e = u * u * u * (u * (6 * u - 15) + 10);
    const de = 30 * u * u * (u - 1) * (u - 1);
    return { pos: hold + (distance - hold) * e, speed: ((distance - hold) * de) / (clickMs / 1000) };
  }
  return { pos: distance, speed: 0 };
}
