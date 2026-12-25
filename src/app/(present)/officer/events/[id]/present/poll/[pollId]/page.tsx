import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { OfficersOnly } from "@/components/OfficersOnly";
import { getOfficer } from "@/lib/auth";
import { isUuid } from "@/lib/events";
import { createClient } from "@/lib/supabase/server";
import { loadProjectorPoll } from "../../../polls/[pollId]/load";
import { loadPresenterBase } from "../../_live/load";
import { LivePresenterClient } from "../../_live/LivePresenterClient";

export const metadata: Metadata = { title: "Present poll" };

export default function PresentPollPage({ params }: PageProps<"/officer/events/[id]/present/poll/[pollId]">) {
  return (
    <Suspense fallback={<div className="grid min-h-dvh place-items-center font-display text-2xl font-bold text-maize">Loading…</div>}>
      <PresentPoll params={params} />
    </Suspense>
  );
}

async function PresentPoll({ params }: { params: PageProps<"/officer/events/[id]/present/poll/[pollId]">["params"] }) {
  const { id, pollId } = await params;
  if (!(await getOfficer(`/officer/events/${id}/present/poll/${pollId}`))) {
    return (
      <div className="mx-auto max-w-md p-8">
        <OfficersOnly />
      </div>
    );
  }
  if (!isUuid(id) || !isUuid(pollId)) notFound();
  const base = await loadPresenterBase(id);
  if (!base) notFound();
  // A deleted poll still opens (it says so) rather than a 404.
  const poll = await loadProjectorPoll(await createClient(), id, pollId);
  // Voting is over: nothing to answer, so straight to the results.
  if (poll?.status === "closed") redirect(`/officer/events/${id}/polls/${pollId}`);
  return <LivePresenterClient base={base} item={{ type: "poll", id: pollId, initial: poll }} />;
}
