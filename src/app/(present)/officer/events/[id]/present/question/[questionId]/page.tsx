import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { OfficersOnly } from "@/components/OfficersOnly";
import { getOfficer } from "@/lib/auth";
import { isUuid } from "@/lib/events";
import { createClient } from "@/lib/supabase/server";
import { loadPresenterBase } from "../../_live/load";
import { LivePresenterClient } from "../../_live/LivePresenterClient";
import { loadPresenterQuestion } from "../../_live/types";

export const metadata: Metadata = { title: "Present question" };

export default function PresentQuestionPage({ params }: PageProps<"/officer/events/[id]/present/question/[questionId]">) {
  return (
    <Suspense fallback={<div className="grid min-h-dvh place-items-center font-display text-2xl font-bold text-maize">Loading…</div>}>
      <PresentQuestion params={params} />
    </Suspense>
  );
}

async function PresentQuestion({ params }: { params: PageProps<"/officer/events/[id]/present/question/[questionId]">["params"] }) {
  const { id, questionId } = await params;
  if (!(await getOfficer(`/officer/events/${id}/present/question/${questionId}`))) {
    return (
      <div className="mx-auto max-w-md p-8">
        <OfficersOnly />
      </div>
    );
  }
  if (!isUuid(id) || !isUuid(questionId)) notFound();
  const base = await loadPresenterBase(id);
  if (!base) notFound();
  // A deleted question still opens (it says so) rather than a 404.
  const question = await loadPresenterQuestion(await createClient(), id, questionId);
  return <LivePresenterClient base={base} item={{ type: "question", id: questionId, initial: question }} />;
}
