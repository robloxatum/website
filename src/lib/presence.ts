// Who is still at an event. No runtime imports: the unit tests run this file
// directly with Node. The database (20261230000000_event_presence.sql) decides;
// this is wording and checked values. Attendance is separate and never changes.

/** See private.presence_state() in the migration. */
export type PresenceState = "here" | "left" | "waiting" | "no_answer" | "unknown";
const STATES: readonly string[] = ["here", "left", "waiting", "no_answer", "unknown"];

export const ROLL_CALL_MINUTES = [1, 2, 3, 5, 10] as const;
export const ROLL_CALL_DEFAULT = 3;

export type RollCall = { running: boolean; ends_in: number };
/** What event_presence_overview() returns (officers only). */
export type PresenceOverview = {
  checked_in: number;
  here: number;
  answered: number;
  roll_call: RollCall | null;
  states: Record<string, PresenceState>;
};
export const EMPTY_PRESENCE: PresenceOverview = { checked_in: 0, here: 0, answered: 0, roll_call: null, states: {} };

const count = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : 0);

export function parsePresence(data: unknown): PresenceOverview {
  if (!data || typeof data !== "object") return EMPTY_PRESENCE;
  const d = data as Partial<PresenceOverview>;
  return {
    checked_in: count(d.checked_in),
    here: count(d.here),
    answered: count(d.answered),
    roll_call: d.roll_call ? { running: d.roll_call.running === true, ends_in: count(d.roll_call.ends_in) } : null,
    states: Object.fromEntries(Object.entries(d.states ?? {}).filter(([, s]) => STATES.includes(s))),
  };
}

/** Can be put on a team (private.at_event()). */
export function atEvent(state: PresenceState | undefined): boolean {
  return state !== "left" && state !== "no_answer";
}

/** One row of my_event_presence(): the member at a live event they're checked in to. */
export type MyPresence = {
  event_id: string;
  event_title: string;
  state: PresenceState;
  /** Only while a roll call runs. */
  roll_call_started_at: string | null;
  roll_call_ends_in: number | null;
};

/** What to tell a member when set_my_presence() refuses (its hint says why). */
export function presenceError(error: { code?: string; hint?: string | null }): string {
  if (!error.code) return "No connection. Try again.";
  if (error.hint === "ended") return "This event isn't on right now.";
  if (error.hint === "rate_limited") return "Too many changes. Try again in a few minutes.";
  return "Couldn't save that. Please try again.";
}

/** 125 → "2:05". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
