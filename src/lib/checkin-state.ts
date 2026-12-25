import type { OfficerEvent } from "./types";

/** Same rule as public.checkin_is_open() in the database, for live UI updates. */
export function isCheckinOpen(
  e: Pick<OfficerEvent, "checkin_open" | "checkin_reopened" | "checkin_reopened_until" | "ends_at">,
  now = Date.now(),
) {
  if (!e.checkin_open) return false;
  if (now < new Date(e.ends_at).getTime()) return true;
  // Reopened after the event: for an hour.
  return e.checkin_reopened && !!e.checkin_reopened_until && now < new Date(e.checkin_reopened_until).getTime();
}

/** Code format: 5 letters, no I or O. */
export const CODE_PATTERN = /^[A-HJ-NP-Z]{5}$/;

export function normalizeCode(input: string) {
  return input.replace(/\s/g, "").toUpperCase();
}
