import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { OfficersOnly } from "@/components/OfficersOnly";
import { getOfficer } from "@/lib/auth";
import { isUuid } from "@/lib/events";
import { createClient } from "@/lib/supabase/server";
import { AnswersClient, type ProjectorQuestion } from "./AnswersClient";

export const metadata: Metadata = { title: "Answers" };

export default function AnswersPage({ params }: PageProps<"/officer/events/[id]/answers">) {
  return (
    <Suspense fallback={<div className="grid min-h-dvh place-items-center font-display text-2xl font-bold text-maize">Loading…</div>}>
      <Answers params={params} />
    </Suspense>
  );
}

async function Answers({ params }: { params: PageProps<"/officer/events/[id]/answers">["params"] }) {
  const { id } = await params;
  if (!(await getOfficer(`/officer/events/${id}/answers`))) {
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
  return <AnswersClient eventId={event.id} eventTitle={event.title} initial={await loadProjector(supabase, event.id)} />;
}

/** The open question (or the latest one) and only the answers an officer tapped Show. */
async function loadProjector(supabase: Awaited<ReturnType<typeof createClient>>, eventId: string): Promise<ProjectorQuestion | null> {
  const { data: q } = await supabase
    .from("event_questions")
    .select("id, text, is_open")
    .eq("event_id", eventId)
    .order("is_open", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ id: string; text: string; is_open: boolean }>();
  if (!q) return null;
  const { data } = await supabase.rpc("list_question_answers", { p_question_id: q.id });
  const answers = (Array.isArray(data) ? (data as { id: string; text: string; shown: boolean }[]) : []).filter((a) => a.shown);
  return { ...q, answers: answers.map(({ id, text }) => ({ id, text })) };
}
