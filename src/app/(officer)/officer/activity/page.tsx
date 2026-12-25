import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { OfficersOnly } from "@/components/OfficersOnly";
import { PageHeader, Skeleton } from "@/components/ui/Primitives";
import { button, card } from "@/components/ui/styles";
import { ACTIVITY_TYPES } from "@/lib/activity";
import { getOfficer } from "@/lib/auth";
import { ActivityRows } from "../_components/ActivityLog";
import { AUDIT_PAGE, getAuditLog } from "../data";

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

const href = (type: string | null, before?: number) => {
  const q = new URLSearchParams();
  if (type) q.set("type", type);
  if (before) q.set("before", String(before));
  return `/officer/activity${q.size ? `?${q}` : ""}`;
};

/** The owner only: owner_audit_log() refuses everyone else, whatever this page shows. */
async function Activity({ searchParams }: Pick<PageProps<"/officer/activity">, "searchParams">) {
  const officer = await getOfficer("/officer/activity");
  if (!officer) return <OfficersOnly />;
  if (!officer.is_owner) return <p className={`${card} p-5 text-fg-2`}>Only the club&apos;s owner can see the activity log.</p>;
  const params = await searchParams;
  const type = ACTIVITY_TYPES.find((t) => t.id === params.type) ?? null;
  const before = Number(params.before) || null;
  const rows = await getAuditLog(null, before, type?.actions ?? null);
  return (
    <div className="space-y-4">
      <nav aria-label="Filter by type" className="flex flex-wrap gap-2">
        {[{ id: null, label: "Everything" }, ...ACTIVITY_TYPES].map((t) => {
          const on = t.id === (type?.id ?? null);
          return (
            <Link key={t.label} href={href(t.id)} aria-current={on ? "page" : undefined} className={button({ variant: on ? "primary" : "secondary", size: "sm" })}>
              {t.label}
            </Link>
          );
        })}
      </nav>
      <div className={`${card} p-4 sm:p-5`}>
        {rows.length ? <ActivityRows rows={rows} showEvent /> : <p className="text-fg-2">Nothing here yet.</p>}
      </div>
      {(before !== null || rows.length === AUDIT_PAGE) && (
        <p className="flex gap-3">
          {before !== null && (
            <Link href={href(type?.id ?? null)} className={button({ variant: "secondary", size: "sm" })}>
              Newest
            </Link>
          )}
          {rows.length === AUDIT_PAGE && (
            <Link href={href(type?.id ?? null, rows[rows.length - 1].id)} className={button({ variant: "secondary", size: "sm" })}>
              Older
            </Link>
          )}
        </p>
      )}
    </div>
  );
}
