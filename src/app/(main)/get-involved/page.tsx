import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { RoleList } from "@/components/content/SiteContent";
import { PageHeader, Skeleton } from "@/components/ui/Primitives";
import { button, card, container } from "@/components/ui/styles";
import { getProfile } from "@/lib/auth";
import { pageMetadata } from "@/lib/metadata";
import { getInvolved, type PublicRole } from "@/lib/site-content-data";
import { createClient } from "@/lib/supabase/server";
import { ClosedAnswer, InvolvedForm } from "./InvolvedForm";

export const metadata: Metadata = pageMetadata({
  title: "Get involved",
  description: "Help run Roblox at UM: tell the officers what you'd like to work on.",
  path: "/get-involved",
});

export default async function GetInvolvedPage() {
  const { open, roles } = await getInvolved();
  return (
    <div className={`${container} max-w-xl! pt-10`}>
      <PageHeader
        label="Help run the club"
        title="Get involved"
        description={open ? "Tell the officers what you'd like to work on." : undefined}
      />
      {open ? (
        <Suspense fallback={<Skeleton className="h-96" />}>
          <OpenForm roles={roles} />
        </Suspense>
      ) : (
        <>
          <p className={`${card} p-5 text-fg-2`}>We&apos;re not taking answers right now. Say hi to an officer at an event, or check back later.</p>
          <Suspense fallback={null}>
            <AnswerWhileClosed />
          </Suspense>
        </>
      )}
    </div>
  );
}

type Saved = { why: string; involved_picks: { role_id: string; involved_roles: { name: string } | null }[] };

/** The member's own answer (row level security also lets officers read others', so ask for theirs). */
async function getAnswer(userId: string): Promise<Saved | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("involved_answers")
    .select("why, involved_picks(role_id, involved_roles(name))")
    .eq("user_id", userId)
    .maybeSingle<Saved>();
  if (error) throw new Error(`Couldn't load a Get involved answer: ${error.message}`);
  return data;
}

async function OpenForm({ roles }: { roles: PublicRole[] }) {
  const profile = await getProfile();
  if (!profile?.onboarded_at) {
    return (
      <div className="space-y-5">
        <RoleList roles={roles} />
        <Link href="/login?next=/get-involved" className={button({ size: "lg", full: true })}>
          Sign in to answer
        </Link>
        <p className="text-center text-sm text-fg-2">First time? Signing in with your umich.edu account creates your account.</p>
      </div>
    );
  }
  const saved = await getAnswer(profile.id);
  const listed = new Set(roles.map((r) => r.id));
  return (
    <InvolvedForm
      roles={roles.map(({ id, name, blurb }) => ({ id, name, blurb }))}
      answer={saved && { why: saved.why, roles: saved.involved_picks.map((p) => p.role_id).filter((id) => listed.has(id)) }}
    />
  );
}

async function AnswerWhileClosed() {
  const profile = await getProfile();
  const saved = profile && (await getAnswer(profile.id));
  if (!saved) return null;
  // One that's off the list now has no name for members.
  return <ClosedAnswer why={saved.why} roles={saved.involved_picks.map((p) => p.involved_roles?.name ?? "One that's no longer on the list")} />;
}
