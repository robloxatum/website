"use client";

import { MessageCircleQuestion } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ProjectorShell } from "@/components/present/ProjectorShell";
import { loadClient } from "@/lib/supabase/client-lazy";
import { useLiveTopics, useNewestOnly } from "@/lib/use-live-topics";

export type ProjectorQuestion = { id: string; text: string; is_open: boolean; answers: { id: string; text: string }[] };

/**
 * Projector view: the event's open question (or the latest one) and ONLY the
 * answers an officer tapped Show, newest first, big. Live: an empty "changed"
 * on answers:<event id> (officers only), then a re-read. Plain text only.
 */
export function AnswersClient({ eventId, eventTitle, initial }: { eventId: string; eventTitle: string; initial: ProjectorQuestion | null }) {
  const [question, setQuestion] = useState(initial);

  const begin = useNewestOnly();
  const reload = useCallback(async () => {
    const isNewest = begin();
    const supabase = await loadClient();
    const { data: q } = await supabase
      .from("event_questions")
      .select("id, text, is_open")
      .eq("event_id", eventId)
      .order("is_open", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle<{ id: string; text: string; is_open: boolean }>();
    if (!isNewest()) return;
    if (!q) return setQuestion(null);
    const { data } = await supabase.rpc("list_question_answers", { p_question_id: q.id });
    if (!Array.isArray(data) || !isNewest()) return;
    const shown = (data as { id: string; text: string; shown: boolean }[]).filter((a) => a.shown);
    setQuestion({ ...q, answers: shown.map(({ id, text }) => ({ id, text })) });
  }, [eventId, begin]);

  useLiveTopics([`answers:${eventId}`], () => void reload(), 10_000);

  // Keep the projector laptop's screen awake.
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    const request = () =>
      navigator.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => {});
    void request();
    const onVisible = () => document.visibilityState === "visible" && void request();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release();
    };
  }, []);

  const answers = question?.answers ?? [];

  return (
    <ProjectorShell exitHref={`/officer/events/${eventId}`}>
      <div className="mx-auto mt-2 w-full max-w-7xl shrink-0 text-center sm:mt-6">
        <p className="text-sm text-fg-2 sm:text-2xl">{eventTitle}</p>
        {question ? (
          <h1 className="mt-1 text-2xl leading-tight break-words text-maize sm:mt-2 sm:text-6xl">{question.text}</h1>
        ) : (
          <h1 className="mt-1 flex items-center justify-center gap-3 text-2xl text-maize sm:mt-2 sm:text-5xl">
            <MessageCircleQuestion aria-hidden="true" className="size-8 sm:size-10" />
            No question yet
          </h1>
        )}
      </div>

      {/* Answers scroll in their own area; the top bar and question stay put. */}
      <div className="mx-auto mt-4 min-h-0 w-full max-w-7xl flex-1 overflow-y-auto overscroll-contain sm:mt-8">
        {answers.length === 0 ? (
          <p className="mt-6 text-center text-lg text-fg-2 sm:mt-10 sm:text-3xl">
            {question ? "Answers you tap Show on appear here." : "Ask one from the event page."}
          </p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 sm:gap-4 xl:grid-cols-3" aria-label="Answers on screen" aria-live="polite">
            {answers.map((a) => (
              <li
                key={a.id}
                className="rounded-3xl border border-line bg-surface px-5 py-4 text-center font-display text-2xl leading-snug font-extrabold break-words text-fg motion-safe:animate-pop sm:px-6 sm:py-6 sm:text-4xl"
              >
                {a.text}
              </li>
            ))}
          </ul>
        )}
      </div>
    </ProjectorShell>
  );
}
