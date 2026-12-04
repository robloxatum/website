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
