import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { OfficersOnly } from "@/components/OfficersOnly";
import { PageHeader, Skeleton } from "@/components/ui/Primitives";
import { getOfficer } from "@/lib/auth";
import { headshotsFor } from "@/lib/roblox";
import { ActivityLog } from "../_components/ActivityLog";
import { AUDIT_PAGE, getAuditLog } from "../data";
import { getMembers } from "./data";
import { MembersTable } from "./MembersTable";

export const metadata: Metadata = { title: "Members" };

export default function MembersPage({ searchParams }: PageProps<"/officer/members">) {
  return (
    <div>
      <PageHeader label="Officer portal" title="Members" description="Everyone who has signed up, with their attendance." />
      <Suspense fallback={<Skeleton className="h-96" />}>
        <Members searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Members({ searchParams }: Pick<PageProps<"/officer/members">, "searchParams">) {
  const officer = await getOfficer("/officer/members");
  if (!officer) return <OfficersOnly />;
  const before = Number((await searchParams).before) || null;
  const [members, log] = await Promise.all([getMembers(), officer.is_owner ? getAuditLog(null, before) : null]);
  // Roblox headshots (cached ~1 hour; null → initial-letter icon).
  const avatars = await headshotsFor(members);
  return (
    <>
      <MembersTable members={members.map((m, i) => ({ ...m, avatar: avatars[i] }))} currentUserId={officer.id} canManageOfficers={officer.is_owner} />
      {log && (
        <ActivityLog
          rows={log}
          showEvent
          open={before !== null}
          more={
            (before !== null || log.length === AUDIT_PAGE) && (
              <p className="mt-4 flex gap-4 text-sm font-semibold text-maize">
                {before !== null && <Link href="/officer/members">Newest</Link>}
                {log.length === AUDIT_PAGE && <Link href={`/officer/members?before=${log[log.length - 1].id}`}>Older</Link>}
              </p>
            )
          }
        />
      )}
    </>
  );
}
