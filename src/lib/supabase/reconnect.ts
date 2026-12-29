// How long a screen waits before connecting to live updates again. No runtime
// imports: the unit tests run this file with Node.

/** Longest random wait, so a roomful of phones back from a Wi-Fi drop doesn't connect in the same second. */
export const SPREAD_MS = 6_000;
const STEPS_MS = [500, 2_000, 5_000, 10_000];

/** `tries`: 1 for the first. */
export function reconnectAfterMs(tries: number, random = Math.random): number {
  return STEPS_MS[Math.min(Math.max(tries, 1), STEPS_MS.length) - 1] + Math.round(random() * SPREAD_MS);
}
