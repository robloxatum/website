import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { OfficersOnly } from "@/components/OfficersOnly";
import { getOfficer } from "@/lib/auth";
import { isUuid } from "@/lib/events";
import { readPollResults } from "@/lib/panel-reads";
import { createClient } from "@/lib/supabase/server";
import { loadProjectorPoll } from "./load";
import { PollProjectorClient } from "./PollProjectorClient";

export const metadata: Metadata = { title: "Poll results" };

export default function PollProjectorPage({ params }: PageProps<"/officer/events/[id]/polls/[pollId]">) {
  return (
    <Suspense fallback={<div className="grid min-h-dvh place-items-center font-display text-2xl font-bold text-maize">Loading…</div>}>
      <PollProjector params={params} />
    </Suspense>
  );
}

async function PollProjector({ params }: { params: PageProps<"/officer/events/[id]/polls/[pollId]">["params"] }) {
  const { id, pollId } = await params;
  if (!(await getOfficer(`/officer/events/${id}/polls/${pollId}`))) {
    return (
      <div className="mx-auto max-w-md p-8">
        <OfficersOnly />
      </div>
    );
  }
  if (!isUuid(id) || !isUuid(pollId)) notFound();
  const supabase = await createClient();
  const { data: event } = await supabase.from("events").select("id, title").eq("id", id).maybeSingle<{ id: string; title: string }>();
  if (!event) notFound();
  const poll = await loadProjectorPoll(supabase, event.id, pollId);
  if (!poll) notFound();
  // Closed: it opens on its results. (Not read here: the page reads them itself.)
  const results = poll.status === "closed" ? await readPollResults(supabase, poll.id).catch(() => null) : null;
  return <PollProjectorClient eventId={event.id} eventTitle={event.title} initial={poll} initialResults={results} />;
}
