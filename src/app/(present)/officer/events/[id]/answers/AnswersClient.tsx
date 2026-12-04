"use client";

import { Maximize, MessageCircleQuestion, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Wordmark } from "@/components/Logo";
import { button } from "@/components/ui/styles";
import { loadClient } from "@/lib/supabase/client-lazy";
import { useLiveTopics } from "@/lib/use-live-topics";

export type ProjectorQuestion = { id: string; text: string; is_open: boolean; answers: { id: string; text: string }[] };

/**
 * Projector view: the event's open question (or the latest one) and ONLY the
 * answers an officer tapped Show, newest first, big. Live: an empty "changed"
 * on answers:<event id> (officers only), then a re-read. Plain text only.
 */
export function AnswersClient({ eventId, eventTitle, initial }: { eventId: string; eventTitle: string; initial: ProjectorQuestion | null }) {
  const [question, setQuestion] = useState(initial);

  const reload = useCallback(async () => {
    const supabase = await loadClient();
    const { data: q } = await supabase
      .from("event_questions")
      .select("id, text, is_open")
      .eq("event_id", eventId)
      .order("is_open", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle<{ id: string; text: string; is_open: boolean }>();
    if (!q) return setQuestion(null);
    const { data } = await supabase.rpc("list_question_answers", { p_question_id: q.id });
    if (!Array.isArray(data)) return;
    const shown = (data as { id: string; text: string; shown: boolean }[]).filter((a) => a.shown);
    setQuestion({ ...q, answers: shown.map(({ id, text }) => ({ id, text })) });
  }, [eventId]);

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
    <div className="relative flex min-h-dvh flex-col overflow-hidden bg-bg p-4 sm:p-8">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,#123a5f_0%,transparent_60%)]" />
      <div className="relative flex items-center justify-between gap-3">
        <Wordmark tone="white" className="h-8 w-auto sm:h-11" />
        <div className="flex gap-2">
          <span className="hidden sm:contents">
            <button
              type="button"
              className={button({ variant: "secondary", size: "sm" })}
              onClick={() =>
                document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()
              }
            >
              <Maximize aria-hidden="true" />
              Fullscreen
            </button>
          </span>
          <Link href={`/officer/events/${eventId}`} className={button({ variant: "secondary", size: "sm" })}>
            <X aria-hidden="true" />
            Exit
          </Link>
        </div>
      </div>

      <div className="relative mx-auto mt-6 w-full max-w-7xl text-center">
        <p className="text-lg text-fg-2 sm:text-2xl">{eventTitle}</p>
        {question ? (
          <h1 className="mt-2 text-3xl leading-tight break-words text-maize sm:text-6xl">{question.text}</h1>
        ) : (
          <h1 className="mt-2 flex items-center justify-center gap-3 text-3xl text-maize sm:text-5xl">
            <MessageCircleQuestion aria-hidden="true" className="size-10" />
            No question yet
          </h1>
        )}
      </div>

      <div className="relative mx-auto mt-8 w-full max-w-7xl flex-1">
        {answers.length === 0 ? (
          <p className="mt-10 text-center text-xl text-fg-2 sm:text-3xl">
            {question ? "Answers you tap Show on appear here." : "Ask one from the event page."}
          </p>
        ) : (
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-label="Answers on screen" aria-live="polite">
            {answers.map((a) => (
              <li
                key={a.id}
                className="rounded-3xl border border-line bg-surface px-6 py-6 text-center font-display text-3xl leading-snug font-extrabold break-words text-fg motion-safe:animate-pop sm:text-4xl"
              >
                {a.text}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
