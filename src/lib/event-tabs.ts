import type { OfficerEvent } from "./types";

/** The officer event page's tabs: the first five are for during an event, the last two for before and after. */
export const EVENT_TABS = ["checkin", "raffle", "polls", "teams", "questions", "attendance", "details"] as const;
export type EventTabId = (typeof EVENT_TABS)[number];

export const isEventTab = (v: unknown): v is EventTabId => EVENT_TABS.includes(v as EventTabId);

/** Where an officer lands without ?tab=: Check-in while it's on (or check-in is open), else Details before and Attendance after. */
export function defaultEventTab(
  e: Pick<OfficerEvent, "starts_at" | "ends_at" | "state">,
  checkinOpen: boolean,
  now = Date.now(),
): EventTabId {
  if (e.state !== "active") return "attendance";
  if (checkinOpen) return "checkin";
  if (now >= new Date(e.ends_at).getTime()) return "attendance";
  return now >= new Date(e.starts_at).getTime() ? "checkin" : "details";
}
