const MIN = 60_000;

/** One tap of "Extend 30 min". */
export const EXTEND_MIN = 30;

/**
 * Something to double-check about an event's times before saving them, or null.
 * The end time closes check-in and hides the game links, so one typed wrong
 * ends the event for everyone. `before` is what was saved: fixing a typo in a
 * past event's description says nothing about its times.
 */
export function eventTimeWarning(
  times: { startsAt: string | null; endsAt: string | null },
  before: { startsAt?: string | null; endsAt?: string | null } = {},
  now = Date.now(),
): string | null {
  if (!times.startsAt || !times.endsAt) return null;
  if (times.startsAt === before.startsAt && times.endsAt === before.endsAt) return null;
  const start = new Date(times.startsAt).getTime();
  const end = new Date(times.endsAt).getTime();
  if (end <= start) return null; // refused anyway, with its own message
  if (end <= now) return "This end time has already passed, so check-in will be closed and members won't see game links.";
  const minutes = Math.round((end - start) / MIN);
  if (minutes < 30) return `This event is only ${minutes} ${minutes === 1 ? "minute" : "minutes"} long. Check-in closes and game links disappear when it ends.`;
  if (start <= now && end - now < 15 * MIN) {
    const left = Math.max(1, Math.round((end - now) / MIN));
    return `This event ends in ${left} ${left === 1 ? "minute" : "minutes"}. Check-in closes and game links disappear then.`;
  }
  return null;
}

/** Opening check-in this long before the start is probably a slip: ask first. */
const EARLY_MIN = 120;

/** "4 days", "5 hours": how far off the start is, if opening check-in now should be asked about; otherwise null. */
export function opensEarly(startsAt: string, now = Date.now()): string | null {
  const minutes = (new Date(startsAt).getTime() - now) / MIN;
  if (!(minutes > EARLY_MIN)) return null;
  const hours = Math.floor(minutes / 60);
  const [n, unit] = hours >= 48 ? [Math.floor(hours / 24), "days"] : [hours, "hours"];
  return `${n} ${unit}`;
}

/** Offer "Extend 30 min" from an hour before the end until 3 hours after it. */
export function canExtend(endsAt: string, now = Date.now()): boolean {
  const left = new Date(endsAt).getTime() - now;
  return left <= 60 * MIN && left > -180 * MIN;
}

/** The new end: 30 minutes after the old one, or from now if the event already ended. */
export function extendedEnd(endsAt: string, now = Date.now()): string {
  return new Date(Math.max(new Date(endsAt).getTime(), now) + EXTEND_MIN * MIN).toISOString();
}
