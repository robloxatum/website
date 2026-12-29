// The owner's activity log: what can be on it, in groups to filter by. No
// runtime imports: the unit tests run this file directly with Node, and check
// it against the actions the database allows.

export const ACTION_LABELS = {
  checkin_removed: "Check-in removed",
  manual_entry_removed: "Manual entry removed",
  manual_entry_added: "Attendance added by hand",
  raffle_win_skipped: "Raffle win skipped",
  officer_added: "Made an officer",
  officer_removed: "No longer an officer",
  role_changed: "Role changed",
  account_deleted: "Account deleted",
  members_exported: "Member list exported",
  attendance_exported: "Attendance exported",
  backup_exported: "Full backup downloaded",
  marked_here: "Marked as here",
  marked_left: "Marked as left",
  mark_cleared: "Here/Left mark cleared",
  no_answers_marked_left: "No-answers marked as left",
  event_edited: "Event edited",
  event_cancelled: "Event cancelled",
  event_archived: "Event archived",
  event_restored: "Event restored",
  event_deleted: "Event deleted",
  checkin_opened: "Check-in opened",
  checkin_closed: "Check-in closed",
  announcement_published: "Announcement published",
  announcement_cleared: "Announcement cleared",
  raffle_deleted: "Raffle wheel deleted",
  involved_opened: "Get involved form opened",
  involved_closed: "Get involved form closed",
} as const;
export type AuditAction = keyof typeof ACTION_LABELS;

export const ACTIVITY_TYPES: { id: string; label: string; actions: AuditAction[] }[] = [
  {
    id: "events",
    label: "Events & check-in",
    actions: ["event_edited", "event_cancelled", "event_archived", "event_restored", "event_deleted", "checkin_opened", "checkin_closed"],
  },
  { id: "attendance", label: "Attendance", actions: ["checkin_removed", "manual_entry_removed", "manual_entry_added"] },
  { id: "here-left", label: "Here / Left", actions: ["marked_here", "marked_left", "mark_cleared", "no_answers_marked_left"] },
  { id: "roles", label: "Roles & accounts", actions: ["officer_added", "officer_removed", "role_changed", "account_deleted"] },
  { id: "exports", label: "Exports", actions: ["members_exported", "attendance_exported", "backup_exported"] },
  { id: "raffle", label: "Raffle", actions: ["raffle_win_skipped", "raffle_deleted"] },
  { id: "announcements", label: "Announcements", actions: ["announcement_published", "announcement_cleared"] },
  { id: "get-involved", label: "Get involved", actions: ["involved_opened", "involved_closed"] },
];

/** One thing an edit changed. The description and pictures come without values, and an empty value isn't there. */
export type EventChange = { field: string; from?: string | number; to?: string | number };

const FIELD_LABELS: Record<string, string> = {
  title: "Title",
  starts_at: "Starts",
  ends_at: "Ends",
  location: "Location",
  category: "Category",
  capacity: "Capacity",
  description: "Description",
  flyer: "Flyer",
  cover: "Cover picture",
  recap: "Recap link",
};

/** "Capacity: none → 40", or "Flyer changed". `show` turns a stored time or category into words. */
export function describeChange({ field, from, to }: EventChange, show: (field: string, value: string | number) => string = (_, v) => String(v)): string {
  const label = FIELD_LABELS[field] ?? field;
  const empty = (v: EventChange["from"]) => v === undefined || v === "";
  if (empty(from) && empty(to)) return `${label} changed`;
  const word = (v: EventChange["from"]) => (v === undefined || v === "" ? "none" : show(field, v));
  return `${label}: ${word(from)} → ${word(to)}`;
}
