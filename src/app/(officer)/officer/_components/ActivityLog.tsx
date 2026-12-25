import type { ReactNode } from "react";
import { card } from "@/components/ui/styles";
import { ROLE_NAMES } from "@/lib/roles";
import { formatDateTime } from "@/lib/time";
import type { AuditRow } from "../data";

const LABEL: Record<AuditRow["action"], string> = {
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
};

/** What officers and the owner did (owner only). Nobody can edit it. */
export function ActivityLog({ rows, showEvent = false, open = false, more }: { rows: AuditRow[]; showEvent?: boolean; open?: boolean; more?: ReactNode }) {
  return (
    <details open={open} className={`${card} mt-3 p-4`}>
      <summary className="cursor-pointer font-semibold text-fg">Activity log{!showEvent && ` (${rows.length})`}</summary>
      <p className="mt-2 text-sm text-fg-3">Only you, the owner, can see this. Nobody can change it.</p>
      <ul className="mt-3 space-y-3 text-sm text-fg-2">
        {rows.map((r) => (
          <li key={r.id} className="break-words">
            <span className="font-semibold text-fg">
              {LABEL[r.action] ?? r.action}
              {r.uniqname && `: ${r.member || r.uniqname} (${r.uniqname})`}
              {r.members && ` (${r.members.length})`}
            </span>
            {r.role_from && r.role_to && ` · ${ROLE_NAMES[r.role_from]} → ${ROLE_NAMES[r.role_to]}`}
            {r.wheel && ` · ${r.wheel}`}
            {showEvent && r.event_title && ` · ${r.event_title}`}
            {r.members && (
              <>
                <br />
                {r.members.join(", ")}
              </>
            )}
            <br />
            {formatDateTime(r.at)} by {r.actor || "someone outside the site"}
            {r.reason && <> · Reason: {r.reason}</>}
          </li>
        ))}
      </ul>
      {rows.length === 0 && <p className="text-sm text-fg-2">Nothing yet.</p>}
      {more}
    </details>
  );
}
