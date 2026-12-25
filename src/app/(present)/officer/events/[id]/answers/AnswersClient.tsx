"use client";

import { Cloud, List, MessageCircleQuestion } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ProjectorShell } from "@/components/present/ProjectorShell";
import { WordCloud } from "@/components/questions/WordCloud";
import { button } from "@/components/ui/styles";
import { projectorAnswers } from "@/lib/live-questions";
import { readAnswers } from "@/lib/panel-reads";
import { loadClient } from "@/lib/supabase/client-lazy";
import { useLiveTopics, useRefresh } from "@/lib/use-live-topics";

export type ProjectorQuestion = {
  id: string;
  text: string;
  is_open: boolean;
  /** Only the answers an officer tapped Show. */
  answers: { id: string; text: string }[];
  /** The same Shown answers' text, for the word cloud. */
  cloud: string[];
};

/**
 * Projector view: the event's open question (or the latest one) and ONLY the
 * answers an officer tapped Show, newest first, big. Or, with Word cloud on,
 * the words of those same Shown answers (bigger = more common; anonymous like
 * the answers). Word cloud starts off, and turns off again whenever the
 * projected question changes. Live: an empty "changed" on answers:<event id> (officers
 * only), then a re-read. Plain text only.
 */
export function AnswersClient({ eventId, eventTitle, initial }: { eventId: string; eventTitle: string; initial: ProjectorQuestion | null }) {
  const [question, setQuestion] = useState(initial);
  // Word cloud is on only for the question it was turned on for: a new
  // question starts with it off.
  const [cloudFor, setCloudFor] = useState<string | null>(null);
  const cloudOn = !!question && cloudFor === question.id;

  const reload = useRefresh(
    useCallback(async (isNewest) => {
      const supabase = await loadClient();
      const { data: q, error } = await supabase
        .from("event_questions")
        .select("id, text, is_open")
        .eq("event_id", eventId)
        .order("is_open", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle<{ id: string; text: string; is_open: boolean }>();
      // Couldn't read it: keep what's on screen (only a real answer can say there's no question).
      if (error) throw new Error(`question: ${error.message}`);
      if (!isNewest()) return;
      if (!q) return setQuestion(null);
      const answers = await readAnswers(supabase, q.id);
      if (isNewest()) setQuestion({ ...q, ...projectorAnswers(answers) });
    }, [eventId]),
  );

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
    <ProjectorShell
      exitHref={`/officer/events/${eventId}?tab=questions`}
      actions={
        <button
          type="button"
          aria-pressed={cloudOn}
          aria-label="Word cloud"
          onClick={() => setCloudFor(cloudOn ? null : (question?.id ?? null))}
          className={button({ variant: cloudOn ? "primary" : "secondary", size: "sm" })}
        >
          {cloudOn ? <List aria-hidden="true" /> : <Cloud aria-hidden="true" />}
          <span className="hidden sm:inline">Word cloud</span>
        </button>
      }
    >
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
        {cloudOn ? (
          <WordCloud texts={question?.cloud ?? []} />
        ) : answers.length === 0 ? (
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
