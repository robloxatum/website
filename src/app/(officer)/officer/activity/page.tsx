import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { Suspense } from "react";
import { OfficersOnly } from "@/components/OfficersOnly";
import { PageHeader, Skeleton } from "@/components/ui/Primitives";
import { button, card, field } from "@/components/ui/styles";
import { ACTIVITY_TYPES } from "@/lib/activity";
import { getOfficer } from "@/lib/auth";
import { formatDateYearIfOld } from "@/lib/time";
import { isUuid } from "@/lib/events";
import { ActivityRows } from "../_components/ActivityLog";
import { AUDIT_PAGE, getAuditFilters, getAuditLog } from "../data";

export const metadata: Metadata = { title: "Activity log" };

export default function ActivityPage({ searchParams }: PageProps<"/officer/activity">) {
  return (
    <div>
      <PageHeader label="Officer portal" title="Activity log" description="What officers did, newest first. Only the owner can see this, and nobody can change it." />
      <Suspense fallback={<Skeleton className="h-96" />}>
        <Activity searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

type Filters = { type: string | null; who: string | null; event: string | null };

const href = ({ type, who, event }: Filters, before?: number) => {
  const q = new URLSearchParams();
  if (type) q.set("type", type);
  if (who) q.set("who", who);
  if (event) q.set("event", event);
  if (before) q.set("before", String(before));
  return `/officer/activity${q.size ? `?${q}` : ""}`;
};

const uuid = (value: string | string[] | undefined) => (typeof value === "string" && isUuid(value) ? value : null);

/** The owner only: owner_audit_log() refuses everyone else, whatever this page shows. */
async function Activity({ searchParams }: Pick<PageProps<"/officer/activity">, "searchParams">) {
  const officer = await getOfficer("/officer/activity");
  if (!officer) return <OfficersOnly />;
  if (!officer.is_owner) return <p className={`${card} p-5 text-fg-2`}>Only the club&apos;s owner can see the activity log.</p>;
  const params = await searchParams;
  const type = ACTIVITY_TYPES.find((t) => t.id === params.type) ?? null;
  const before = Number(params.before) || null;
  const filters: Filters = { type: type?.id ?? null, who: uuid(params.who), event: uuid(params.event) };
  const [rows, { people, events }] = await Promise.all([
    getAuditLog({ eventId: filters.event, actorId: filters.who, before, actions: type?.actions ?? null }),
    getAuditFilters(),
  ]);
  return (
    <div className="space-y-4">
      <nav aria-label="Filter by type" className="flex flex-wrap gap-2">
        {[{ id: null, label: "Everything" }, ...ACTIVITY_TYPES].map((t) => {
          const on = t.id === filters.type;
          return (
            <Link key={t.label} href={href({ ...filters, type: t.id })} aria-current={on ? "page" : undefined} className={button({ variant: on ? "primary" : "secondary", size: "sm" })}>
              {t.label}
            </Link>
          );
        })}
      </nav>
      {/* The key: a link that changes the filters changes what the lists show too. */}
      <Form key={`${filters.who} ${filters.event}`} action="/officer/activity" aria-label="Filter by person and event" className="grid grid-cols-2 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        {filters.type && <input type="hidden" name="type" value={filters.type} />}
        <div className="min-w-0">
          <label htmlFor="who" className="mb-1.5 block text-sm font-semibold text-fg">
            Done by
          </label>
          <select id="who" name="who" defaultValue={filters.who ?? ""} className={field}>
            <option value="">Anyone</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-0">
          <label htmlFor="event" className="mb-1.5 block text-sm font-semibold text-fg">
            Event
          </label>
          <select id="event" name="event" defaultValue={filters.event ?? ""} className={field}>
            <option value="">Any event</option>
            {events.map((e) => (
              <option key={e.id} value={e.id}>
                {e.title}
                {e.starts_at && ` (${formatDateYearIfOld(e.starts_at)})`}
              </option>
            ))}
          </select>
        </div>
        <div className="col-span-2 flex gap-2 sm:col-span-1">
          <button type="submit" className={button({ variant: "secondary" })}>
            Show
          </button>
          {(filters.who || filters.event) && (
            <Link href={href({ ...filters, who: null, event: null })} className={button({ variant: "ghost" })}>
              Clear
            </Link>
          )}
        </div>
      </Form>
      <div className={`${card} p-4 sm:p-5`}>
        {rows.length ? (
          <ActivityRows rows={rows} showEvent />
        ) : (
          <p className="text-fg-2">{filters.type || filters.who || filters.event ? "Nothing matches these filters." : "Nothing here yet."}</p>
        )}
      </div>
      {(before !== null || rows.length === AUDIT_PAGE) && (
        <p className="flex gap-3">
          {before !== null && (
            <Link href={href(filters)} className={button({ variant: "secondary", size: "sm" })}>
              Newest
            </Link>
          )}
          {rows.length === AUDIT_PAGE && (
            <Link href={href(filters, rows[rows.length - 1].id)} className={button({ variant: "secondary", size: "sm" })}>
              Older
            </Link>
          )}
        </p>
      )}
    </div>
  );
}
