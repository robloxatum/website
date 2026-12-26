// Raffle ("spin the wheel") pieces with no server dependencies. The database
// decides who is entered and who wins (supabase/migrations/20261214000000_raffle.sql);
// this file only tidies wheel names and works out the animation to a result.
// No runtime imports: the unit tests run this file directly with Node.

import type { SupabaseClient } from "@supabase/supabase-js";

/** Keep in step with raffle_wheels_name_check. */
export const WHEEL_NAME_MAX = 60;

/**
 * More entrants than this and the wheel's slices have no names on them (too
 * thin to read): a big name box under the pointer shows the one passing.
 */
export const WHEEL_MAX_SLICES = 30;

/** Who a wheel includes besides regular members. Chosen when it's made, then fixed (the database keeps it). */
export type RaffleGroups = { include_committee: boolean; include_directors: boolean; include_officers: boolean };

/** "Includes committee members, directors and officers", or null for regular members only. */
export function includesText(w: RaffleGroups): string | null {
  const groups = [w.include_committee && "committee members", w.include_directors && "directors", w.include_officers && "officers"].filter(Boolean);
  if (!groups.length) return null;
  const last = groups.pop();
  return `Includes ${groups.length ? `${groups.join(", ")} and ` : ""}${last}`;
}

/** Someone on the wheel: id and "First L." only. */
export type Entrant = { user_id: string; name: string };

/** What a draw returns: the recorded draw, the winner's id and "First L.". */
export type DrawResult = { draw_id: string; user_id: string; name: string };

/** The wheel's saved winner that no screen has shown yet, if there is one (officers only, RLS). */
export function unshownDraw(supabase: SupabaseClient, wheelId: string) {
  return supabase
    .from("raffle_draws")
    .select("id")
    .eq("wheel_id", wheelId)
    .eq("status", "won")
    .is("shown_at", null)
    .order("drawn_at")
    .limit(1)
    .maybeSingle<{ id: string }>();
}

/** How many draws on this wheel were skipped ("not here"). Officers only, RLS. */
export function countSkips(supabase: SupabaseClient, wheelId: string) {
  return supabase.from("raffle_draws").select("id", { count: "exact", head: true }).eq("wheel_id", wheelId).eq("status", "skipped");
}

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

/** Which slice is under the pointer at `rotation`. */
export function sliceAtPointer(rotation: number, count: number): number {
  const at = (((-rotation) % 360) + 360) % 360;
  return Math.floor(at / (360 / count)) % count;
}

/** How an Epic spin ends. Only the animation: every one lands on the server's winner. */
export type EpicEnding = "nearmiss" | "clean" | "fakeout" | "bounce";

/** How often each ending comes up. */
export const EPIC_ENDINGS: readonly (readonly [EpicEnding, number])[] = [
  ["nearmiss", 0.35], // crawls to the slice before the winner, holds, then tips over
  ["clean", 0.35], // slows smoothly and stops straight on the winner
  ["fakeout", 0.2], // nearly stops on the winner, seems about to tip on to the next, stays
  ["bounce", 0.1], // overshoots a little into the next slice and rocks back
];

/** A random ending (`r` 0 to 1). */
export function pickEpicEnding(r = Math.random()): EpicEnding {
  let acc = 0;
  for (const [ending, p] of EPIC_ENDINGS) {
    acc += p;
    if (r < acc) return ending;
  }
  return EPIC_ENDINGS[EPIC_ENDINGS.length - 1][0];
}

/**
 * Where in the winner's slice an Epic spin stops, as a share of the slice (0
 * to 1) from the edge it comes in by. Near-miss and clean: just past that edge
 * (about 7°), so it stops right after the last tick. Fake-out and bounce: just
 * short of the far edge (about 5°), where it pushes on or rocks back from the
 * next slice. `r` 0 to 1 varies it a little.
 */
export function epicEndingInto(ending: EpicEnding, count: number, r = Math.random()): number {
  if (ending === "fakeout" || ending === "bounce") return 1 - Math.max(0.12, Math.min(0.3, (5 * count) / 360 + 0.04 * r));
  return Math.max(0.16, Math.min(0.42, (7 * count) / 360 + 0.06 * r));
}

/**
 * The rotation that stops slice `index` of `count` under the pointer, `into`
 * of the way in from the edge it enters by, after at least `turns` turns.
 */
export function epicWheelTo(from: number, index: number, count: number, turns: number, into: number): number {
  const slice = 360 / count;
  const at = (index + 1 - into) * slice;
  const delta = (((-at - from) % 360) + 360) % 360;
  return from + turns * 360 + delta;
}

/**
 * "Epic" spin timing (ms): fast and slowing for `fastMs`, then the ending,
 * which always takes the rest of EPIC_SPIN_MS. The near-miss: a crawl past the
 * last few names (`crawlMs`), a near-stop that holds and tips over the edge
 * (`holdMs`), and a quick settle just inside the winner's slice (`settleMs`).
 * Every ending ends with that quick settle, so the last tick is where it stops.
 */
export const EPIC_SPIN = { fastMs: 4300, crawlMs: 2500, holdMs: 1050, settleMs: 150 } as const;
export const EPIC_SPIN_MS = EPIC_SPIN.fastMs + EPIC_SPIN.crawlMs + EPIC_SPIN.holdMs + EPIC_SPIN.settleMs;

/** How far before the winner's slot the near-miss stops (in slots). */
export const EPIC_HOLD_BEFORE = 0.2;

/** How close (in slots) the pointer comes to the next slice in a fake-out. */
export const EPIC_FAKEOUT_GAP = 0.01;

type Seg = { ms: number; at: (u: number) => { pos: number; speed: number } };

// A cubic from (p0, speed v0) to (p1, speed v1) over `sec` seconds.
function hermite(p0: number, p1: number, v0: number, v1: number, sec: number) {
  return (u: number) => {
    const u2 = u * u;
    const u3 = u2 * u;
    const pos = (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * sec * v0 + (-2 * u3 + 3 * u2) * p1 + (u3 - u2) * sec * v1;
    const d = (6 * u2 - 6 * u) * p0 + (3 * u2 - 4 * u + 1) * sec * v0 + (-6 * u2 + 6 * u) * p1 + (3 * u2 - 2 * u) * sec * v1;
    return { pos, speed: d / sec };
  };
}
// Smoothly from p0 to p1 (either way), still at both ends.
function smooth(p0: number, p1: number, sec: number) {
  return (u: number) => ({ pos: p0 + (p1 - p0) * (3 * u * u - 2 * u ** 3), speed: ((p1 - p0) * (6 * u - 6 * u * u)) / sec });
}
// From p0 at speed v, slowing evenly to a stop at p1.
function brake(p0: number, p1: number, sec: number) {
  const v = (2 * (p1 - p0)) / sec;
  return (u: number) => ({ pos: p0 + v * sec * (u - 0.5 * u * u), speed: v * (1 - u) });
}

/**
 * An Epic spin's motion: `(t ms) => { pos, speed }`, `pos` in slots from the
 * start and `speed` in slots per second (negative going back). It covers
 * `distance` slots and stops `into` slots (0 to 1) past the edge of the
 * winner's slot. `crawl`: about how many slots the slow part covers. Only for
 * show: where it stops is set by the caller from the server's winner.
 */
export function epicSpinCurve(distance: number, into: number, crawl = 4, ending: EpicEnding = "nearmiss") {
  const { fastMs, crawlMs, holdMs, settleMs } = EPIC_SPIN;
  const t1 = fastMs / 1000;
  const settle = settleMs / 1000;
  const rest = (crawlMs + holdMs) / 1000; // the ending, before the settle
  const edge = Math.max(0, distance - into); // where the winner's slot starts
  const next = edge + 1; // and ends
  const tail: Seg[] = [];
  let from: number; // where the ending starts
  let v1: number; // and how fast it's going there
  // Speed into the ending: as wanted, but slow enough that the fast part
  // still slows down all the way.
  const startAt = (start: number, want: number) => {
    from = Math.max(0, start);
    v1 = Math.max(0, Math.min(want, from / t1));
  };

  if (ending === "clean") {
    // Slows evenly through the last names, over the winner's edge, and stops.
    const vc = (2 * into) / settle;
    const span = rest;
    // An even slowdown needs v1 = 2k/span - vc, and the fast part must still
    // be slowing into it (v1 <= (edge - k) / t1): k is at most kMax.
    const kMax = (edge / t1 + vc) / (2 / span + 1 / t1);
    const k = Math.min(Math.max(crawl, 2 * vc * span), kMax);
    startAt(edge - k, (2 * k) / span - vc);
    tail.push({ ms: span * 1000, at: hermite(from!, edge, v1!, vc, span) }, { ms: settleMs, at: brake(edge, distance, settle) });
  } else if (ending === "fakeout") {
    // Crawls into the winner's slot and almost stops, creeps up to the next
    // slice (the pointer against its edge), then falls back and stays.
    const touch = next - EPIC_FAKEOUT_GAP;
    const nearly = Math.min(distance - 0.05, touch);
    const k = Math.min(crawl + (nearly - edge), nearly * 0.3);
    startAt(nearly - k, (2 * k) / (crawlMs / 1000));
    tail.push(
      { ms: crawlMs, at: hermite(from!, nearly, v1!, 0, crawlMs / 1000) },
      { ms: holdMs, at: smooth(nearly, touch, holdMs / 1000) },
      { ms: settleMs, at: smooth(touch, distance, settle) },
    );
  } else if (ending === "bounce") {
    // Through the winner's slot and a little over into the next, then back.
    const back = next - distance;
    const over = 0.9 * back;
    const overSec = 0.35;
    const backSec = 0.28;
    const vx = (2 * over) / overSec;
    const inSec = rest + settle - overSec - backSec;
    const kMax = (next / t1 + vx) / (2 / inSec + 1 / t1);
    const k = Math.min(crawl + 2, kMax);
    startAt(next - k, (2 * k) / inSec - vx);
    tail.push(
      { ms: inSec * 1000, at: hermite(from!, next, v1!, vx, inSec) },
      { ms: overSec * 1000, at: brake(next, next + over, overSec) },
      { ms: backSec * 1000, at: smooth(next + over, distance, backSec) },
    );
  } else {
    // The near-miss: crawls to a near-stop just before the winner's slot,
    // holds, tips over its edge (u^p reaches the edge at speed vc), settles.
    const hold = Math.max(0, edge - EPIC_HOLD_BEFORE);
    const k = Math.min(crawl, hold * 0.25);
    startAt(hold - k, (2 * k) / (crawlMs / 1000));
    const vc = (2 * (distance - edge)) / settle;
    const g = edge - hold;
    const t3 = holdMs / 1000;
    const p = g > 1e-9 ? Math.max(2, (vc * t3) / g) : 2;
    tail.push(
      { ms: crawlMs, at: hermite(from!, hold, v1!, 0, crawlMs / 1000) },
      { ms: holdMs, at: (u) => ({ pos: hold + g * u ** p, speed: (g * p * u ** (p - 1)) / t3 }) },
      { ms: settleMs, at: brake(edge, distance, settle) },
    );
  }

  // The fast part: from full speed, slowing evenly to v1 at `from`.
  const f = from!;
  const vEnd = v1!;
  const v0 = (2 * f) / t1 - vEnd;
  const a = (v0 - vEnd) / t1;
  const segs: Seg[] = [{ ms: fastMs, at: (u) => ({ pos: v0 * u * t1 - 0.5 * a * (u * t1) ** 2, speed: v0 - a * u * t1 }) }, ...tail];
  return (t: number): { pos: number; speed: number } => {
    let ms = Math.max(0, t);
    for (const s of segs) {
      if (ms < s.ms) return s.at(ms / s.ms);
      ms -= s.ms;
    }
    return { pos: distance, speed: 0 };
  };
}

/** epicSpinCurve, at one moment. */
export function epicSpinAt(t: number, distance: number, into: number, crawl = 4, ending: EpicEnding = "nearmiss") {
  return epicSpinCurve(distance, into, crawl, ending)(t);
}

/** At most this many ticks a second: faster than that they're a rattle. */
export const EPIC_TICKS_PER_S = 25;

/** How close to a slice edge the pointer must come for a press against it (a fake-out) to click. */
const PEG = 0.03;

/**
 * The wheel's ticks, worked out from where it is drawn each frame: one tick
 * each time a slice edge (`offset + pos` reaching a whole number) passes the
 * pointer, either way, timed where it crossed between the two frames; and one
 * when the wheel pushes the pointer right up against an edge and falls back
 * without passing it. When edges pass faster than `maxPerS` a second, only some
 * of them tick (still always on a real crossing), about `maxPerS` a second.
 * Call the returned function with each frame's time (ms) and position; it
 * returns the times (ms) of the ticks since the last call.
 */
export function epicTicker(offset: number, maxPerS = EPIC_TICKS_PER_S) {
  let prev: { t: number; pos: number } | null = null;
  let dir = 0;
  let credit = 1;
  let last = -Infinity;
  // Never two clicks closer than half the rattle's gap.
  const minGap = 500 / maxPerS;
  return (t: number, pos: number): number[] => {
    const out: number[] = [];
    if (prev && pos !== prev.pos) {
      const a = offset + prev.pos;
      const b = offset + pos;
      const dt = t - prev.t;
      const rate = dt > 0 ? (Math.abs(pos - prev.pos) * 1000) / dt : Infinity;
      const share = Math.min(1, maxPerS / rate);
      const hit = (at: number) => {
        credit = Math.min(2, credit + share);
        if (credit >= 1 && at - last >= minGap) {
          credit -= 1;
          last = at;
          out.push(at);
        }
      };
      if (b > a) {
        for (let k = Math.floor(a) + 1; k <= Math.floor(b); k++) hit(prev.t + ((k - a) / (b - a)) * dt);
      } else {
        // Turned back on the last frame, just short of an edge: it pressed on it.
        if (dir > 0 && Math.ceil(a) - a > 0 && Math.ceil(a) - a < PEG) hit(prev.t);
        for (let k = Math.floor(a); k > Math.floor(b); k--) hit(prev.t + ((a - k) / (a - b)) * dt);
      }
      dir = b > a ? 1 : -1;
    }
    if (!prev || pos !== prev.pos) prev = { t, pos };
    return out;
  };
}

/**
 * Which of the four wheel colors (navy, maize, blue, light maize: 0 to 3)
 * slice `i` of `count` gets. In order around the wheel; where the circle
 * closes (a count that isn't a multiple of 4), never the same color twice
 * in a row.
 */
export function wheelColorIndex(i: number, count: number): number {
  // Last slice would match the first (navy): maize instead (it follows light maize).
  if (count > 1 && i === count - 1 && i % 4 === 0) return 1;
  return i % 4;
}

/**
 * How much of the motion-blur layer covers a wheel of `count` slices turning
 * at `degPerS` (0 to 0.97). At speed the wheel fades to one even color, as a
 * real spinning wheel looks, before its slices could strobe: from a fifth of
 * a slice a frame (at 60 fps) to fully blurred by four fifths.
 */
export function wheelBlur(degPerS: number, count: number): number {
  const slice = 360 / Math.max(count, 1);
  return Math.max(0, Math.min(0.97, (Math.abs(degPerS) - 12 * slice) / (36 * slice)));
}
