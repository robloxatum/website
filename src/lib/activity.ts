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
} as const;
export type AuditAction = keyof typeof ACTION_LABELS;

export const ACTIVITY_TYPES: { id: string; label: string; actions: AuditAction[] }[] = [
  { id: "attendance", label: "Attendance", actions: ["checkin_removed", "manual_entry_removed", "manual_entry_added"] },
  { id: "here-left", label: "Here / Left", actions: ["marked_here", "marked_left", "mark_cleared", "no_answers_marked_left"] },
  { id: "roles", label: "Roles & accounts", actions: ["officer_added", "officer_removed", "role_changed", "account_deleted"] },
  { id: "exports", label: "Exports", actions: ["members_exported", "attendance_exported", "backup_exported"] },
  { id: "raffle", label: "Raffle", actions: ["raffle_win_skipped"] },
];
