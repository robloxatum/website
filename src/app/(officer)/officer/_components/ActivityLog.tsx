import { card } from "@/components/ui/styles";
import { ACTION_LABELS, describeChange } from "@/lib/activity";
import { categoryInfo } from "@/lib/categories";
import { ROLE_NAMES } from "@/lib/roles";
import { formatDateTimeWithYear } from "@/lib/time";
import type { AuditRow } from "../data";

/** One event's log, under its attendance (owner only). Everything is on /officer/activity. */
export function ActivityLog({ rows }: { rows: AuditRow[] }) {
  return (
    <details className={`${card} mt-3 p-4`}>
      <summary className="cursor-pointer font-semibold text-fg">Activity log ({rows.length})</summary>
      <p className="mt-2 text-sm text-fg-3">Only you, the owner, can see this. Nobody can change it.</p>
      <ActivityRows rows={rows} className="mt-3" />
    </details>
  );
}

const showValue = (field: string, value: string | number) =>
  field === "starts_at" || field === "ends_at" ? formatDateTimeWithYear(String(value)) : field === "category" ? categoryInfo(String(value)).label : String(value);

/** What officers and the owner did, newest first. Nobody can edit it. */
export function ActivityRows({ rows, showEvent = false, className = "" }: { rows: AuditRow[]; showEvent?: boolean; className?: string }) {
  return (
    <ul aria-label="Activity" className={`space-y-3 text-sm text-fg-2 ${className}`}>
      {rows.map((r) => (
        <li key={r.id} className="break-words">
          <span className="font-semibold text-fg">
            {ACTION_LABELS[r.action] ?? r.action}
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
          {r.message && (
            <>
              <br />
              &ldquo;{r.message}&rdquo;
            </>
          )}
          {r.changes && (
            <ul aria-label="What changed" className="my-1 list-disc space-y-0.5 pl-5">
              {r.changes.map((c) => (
                <li key={c.field}>{describeChange(c, showValue)}</li>
              ))}
            </ul>
          )}
          {!r.changes && <br />}
          {formatDateTimeWithYear(r.at)} by {r.actor || "someone outside the site"}
          {r.reason && <> · Reason: {r.reason}</>}
        </li>
      ))}
    </ul>
  );
}
