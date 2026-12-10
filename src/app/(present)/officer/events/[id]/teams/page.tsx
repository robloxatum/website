import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { OfficersOnly } from "@/components/OfficersOnly";
import { getOfficer } from "@/lib/auth";
import { isUuid } from "@/lib/events";
import { createClient } from "@/lib/supabase/server";
import { parseOverview } from "@/lib/teams";
import { TeamsProjectorClient } from "./TeamsProjectorClient";

export const metadata: Metadata = { title: "Teams" };

export default function TeamsProjectorPage({ params }: PageProps<"/officer/events/[id]/teams">) {
  return (
    <Suspense fallback={<div className="grid min-h-dvh place-items-center font-display text-2xl font-bold text-maize">Loading…</div>}>
      <TeamsProjector params={params} />
    </Suspense>
  );
}

async function TeamsProjector({ params }: { params: PageProps<"/officer/events/[id]/teams">["params"] }) {
  const { id } = await params;
  if (!(await getOfficer(`/officer/events/${id}/teams`))) {
    return (
      <div className="mx-auto max-w-md p-8">
        <OfficersOnly />
      </div>
    );
  }
  if (!isUuid(id)) notFound();
  const supabase = await createClient();
  const { data: event } = await supabase.from("events").select("id, title").eq("id", id).maybeSingle<{ id: string; title: string }>();
  if (!event) notFound();
  const { data } = await supabase.rpc("event_teams_overview", { p_event_id: event.id });
  return <TeamsProjectorClient eventId={event.id} eventTitle={event.title} initial={parseOverview(data)} />;
}
