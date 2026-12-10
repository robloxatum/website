"use client";

import { Cloud, List, MessageCircleQuestion } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ProjectorShell } from "@/components/present/ProjectorShell";
import { button } from "@/components/ui/styles";
import { projectorAnswers } from "@/lib/live-questions";
import { cloudOrder, wordCloud } from "@/lib/word-cloud";
import { loadClient } from "@/lib/supabase/client-lazy";
import { useLiveTopics, useNewestOnly } from "@/lib/use-live-topics";

export type ProjectorQuestion = {
  id: string;
  text: string;
  is_open: boolean;
  /** Only the answers an officer tapped Show. */
  answers: { id: string; text: string }[];
  /** Every answer that isn't hidden, for the word cloud (text only). */
  cloud: string[];
};

/**
 * Projector view: the event's open question (or the latest one) and ONLY the
 * answers an officer tapped Show, newest first, big. Or, with Word cloud on,
 * the words of every answer that isn't hidden (bigger = more common; anonymous
 * like the answers). Live: an empty "changed" on answers:<event id> (officers
 * only), then a re-read. Plain text only.
 */
export function AnswersClient({ eventId, eventTitle, initial }: { eventId: string; eventTitle: string; initial: ProjectorQuestion | null }) {
  const [question, setQuestion] = useState(initial);
  const [cloudOn, setCloudOn] = useState(false);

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
    setQuestion({ ...q, ...projectorAnswers(data) });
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
    <ProjectorShell
      exitHref={`/officer/events/${eventId}`}
      actions={
        <button
          type="button"
          aria-pressed={cloudOn}
          aria-label="Word cloud"
          onClick={() => setCloudOn((c) => !c)}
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

/** Words from the answers (not hidden ones), sized by how many answers use them. */
function WordCloud({ texts }: { texts: string[] }) {
  const words = cloudOrder(wordCloud(texts));
  if (words.length === 0) {
    return <p className="mt-6 text-center text-lg text-fg-2 sm:mt-10 sm:text-3xl">Words from the answers appear here.</p>;
  }
  return (
    <ul
      className="flex min-h-full flex-wrap content-center items-center justify-center gap-x-4 gap-y-1 py-2 sm:gap-x-8 sm:gap-y-3"
      aria-label="Word cloud"
      data-testid="word-cloud"
    >
      {words.map((w) => (
        <li
          key={w.word}
          data-count={w.count}
          title={`${w.word}: ${w.count}`}
          className={`font-display leading-tight font-extrabold break-all motion-safe:animate-pop ${w.weight >= 0.75 ? "text-maize" : w.weight >= 0.35 ? "text-fg" : "text-fg-2"}`}
          // 1rem → 2.75rem on phones, 1.5rem → 6rem on big screens.
          style={{ fontSize: `clamp(${1 + w.weight * 1.75}rem, ${1.6 + w.weight * 5}vmin, ${1.5 + w.weight * 4.5}rem)` }}
        >
          {w.word}
        </li>
      ))}
    </ul>
  );
}
