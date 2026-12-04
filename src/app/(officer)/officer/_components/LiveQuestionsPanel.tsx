"use client";

import { Eye, EyeOff, MessageCircleQuestion, MonitorPlay, Send, Square } from "lucide-react";
import Link from "next/link";
import { useActionState, useCallback, useId, useState, useTransition } from "react";
import { button, card, field, label } from "@/components/ui/styles";
import { counter, QUESTION_MAX, type Answer } from "@/lib/live-questions";
import { loadClient } from "@/lib/supabase/client-lazy";
import { formatTime } from "@/lib/time";
import { useLiveTopics } from "@/lib/use-live-topics";
import { askQuestion, closeQuestion, setAnswerShown, type AskFormState } from "../actions";
import type { EventQuestionRow } from "../data";

/**
 * Live questions on the officer event page: ask one, watch the answers come
 * in live (newest first), Show an answer on the projector or Hide it, Close
 * the question. Past questions stay listed with their answers.
 *
 * Answers are anonymous: nothing here has (or could get) who sent one.
 * Everything is rendered as plain text.
 */
export function LiveQuestionsPanel({ eventId, initial }: { eventId: string; initial: EventQuestionRow[] }) {
  const [questions, setQuestions] = useState(initial);

  const reload = useCallback(async () => {
    const supabase = await loadClient();
    const { data } = await supabase
      .from("event_questions")
      .select("id, text, is_open, created_at, closed_at")
      .eq("event_id", eventId)
      .order("created_at", { ascending: false });
    if (!Array.isArray(data)) return;
    const withAnswers = await Promise.all(
      data.map(async (q) => {
        const { data: rows } = await supabase.rpc("list_question_answers", { p_question_id: q.id });
        return { ...(q as Omit<EventQuestionRow, "answers">), answers: Array.isArray(rows) ? (rows as Answer[]) : [] };
      }),
    );
    setQuestions(withAnswers);
  }, [eventId]);

  useLiveTopics([`answers:${eventId}`, `question:${eventId}`], () => void reload());

  const open = questions.find((q) => q.is_open) ?? null;
  const past = questions.filter((q) => !q.is_open);

  return (
    <section aria-labelledby="questions-title">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
        <h2 id="questions-title" className="flex items-center gap-2.5 text-xl text-fg">
          <MessageCircleQuestion aria-hidden="true" className="size-6 text-maize" />
          Live questions
        </h2>
        <Link href={`/officer/events/${eventId}/answers`} className={button({ variant: "secondary", size: "sm" })}>
          <MonitorPlay aria-hidden="true" />
          Present answers
        </Link>
      </div>
      <p className="mb-4 text-sm text-fg-2">
        Ask a question and members checked in to this event get a popup to answer (once each, up to 50 characters).
        Answers are anonymous, even to officers. Tap Show to put an answer on the projector.
      </p>

      <div className="space-y-4">
        {open ? (
          <OpenQuestion question={open} onChanged={reload} />
        ) : (
          <div className={`${card} p-5`}>
            <AskForm eventId={eventId} onAsked={reload} />
          </div>
        )}

        {past.length > 0 && (
          <div className="space-y-3">
            <h3 className="text-base font-bold text-fg-2">Past questions</h3>
            {past.map((q) => (
              <details key={q.id} className={`${card} group`}>
                <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-3 px-5 py-3">
                  <span className="min-w-0 font-semibold break-words text-fg">{q.text}</span>
                  <span className="shrink-0 text-sm text-fg-3">
                    {q.answers.length} {q.answers.length === 1 ? "answer" : "answers"} · {formatTime(q.created_at)}
                  </span>
                </summary>
                <div className="border-t border-line/50">
                  <AnswerList answers={q.answers} onChanged={reload} />
                </div>
              </details>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function AskForm({ eventId, onAsked }: { eventId: string; onAsked: () => Promise<void> }) {
  const [state, action, pending] = useActionState<AskFormState, FormData>(async (prev, formData) => {
    const res = await askQuestion(eventId, prev, formData);
    if (res.asked) await onAsked();
    return res;
  }, {});
  const [text, setText] = useState(state.text ?? "");
  const id = useId();
  const count = counter(text, QUESTION_MAX);
  return (
    <form key={state.asked ?? 0} action={action} className="space-y-3">
      <div>
        <label htmlFor={id} className={label}>
          Question
        </label>
        <input
          id={id}
          name="question"
          value={text}
          onChange={(e) => setText(e.target.value)}
          required
          maxLength={QUESTION_MAX}
          placeholder="What should we build next?"
          autoComplete="off"
          className={field}
          aria-describedby={`${id}-count${state.error ? ` ${id}-error` : ""}`}
        />
        <p id={`${id}-count`} className="mt-1 text-right text-xs text-fg-3 tabular-nums">
          {count.label}
        </p>
      </div>
      <button type="submit" disabled={pending || !text.trim()} className={button()}>
        <Send aria-hidden="true" />
        {pending ? "Asking…" : "Ask"}
      </button>
      {state.error && (
        <p id={`${id}-error`} role="alert" className="text-sm font-semibold text-bad">
          {state.error}
        </p>
      )}
    </form>
  );
}

function OpenQuestion({ question, onChanged }: { question: EventQuestionRow; onChanged: () => Promise<void> }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <article className={`${card} overflow-hidden border-maize/60`} aria-labelledby={`q-${question.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-3 p-5">
        <div className="min-w-0">
          <p className="inline-flex items-center gap-1.5 rounded-full border border-ok/50 bg-ok/10 px-2.5 py-0.5 text-xs font-semibold text-ok">
            Open · asked {formatTime(question.created_at)}
          </p>
          <h3 id={`q-${question.id}`} className="mt-2 text-lg break-words text-fg">
            {question.text}
          </h3>
          <p className="text-sm text-fg-2" aria-live="polite">
            {question.answers.length} {question.answers.length === 1 ? "answer" : "answers"}
          </p>
        </div>
        <span className="inline-flex flex-col items-end gap-1">
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              setError(null);
              start(async () => {
                const res = await closeQuestion(question.id);
                if (res.error) setError(res.error);
                else await onChanged();
              });
            }}
            className={button({ variant: "danger", size: "sm" })}
          >
            <Square aria-hidden="true" />
            {pending ? "Closing…" : "Close"}
          </button>
          {error && (
            <span role="alert" className="text-xs font-semibold text-bad">
              {error}
            </span>
          )}
        </span>
      </div>
      <div className="border-t border-line/50">
        <AnswerList answers={question.answers} onChanged={onChanged} />
      </div>
    </article>
  );
}

function AnswerList({ answers, onChanged }: { answers: Answer[]; onChanged: () => Promise<void> }) {
  if (answers.length === 0) return <p className="px-5 py-4 text-sm text-fg-3">No answers yet.</p>;
  return (
    <ul className="divide-y divide-line/40" aria-label="Answers, newest first">
      {answers.map((a) => (
        <AnswerRow key={a.id} answer={a} onChanged={onChanged} />
      ))}
    </ul>
  );
}

function AnswerRow({ answer, onChanged }: { answer: Answer; onChanged: () => Promise<void> }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const set = (show: boolean) => {
    setError(null);
    start(async () => {
      const res = await setAnswerShown(answer.id, show);
      if (res.error) setError(res.error);
      else await onChanged();
    });
  };
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
      <div className="min-w-0">
        {/* Plain text: React escapes it; never rendered as HTML. */}
        <p className={`break-words ${answer.hidden ? "text-fg-3 line-through" : "font-semibold text-fg"}`}>{answer.text}</p>
        <p className="text-xs text-fg-3">
          {formatTime(answer.created_at)}
          {answer.shown && <span className="ml-2 font-semibold text-ok">On the projector</span>}
          {answer.hidden && <span className="ml-2 font-semibold">Hidden</span>}
        </p>
      </div>
      <span className="flex items-center gap-2">
        {!answer.shown && (
          <button type="button" disabled={pending} onClick={() => set(true)} className={button({ size: "sm" })}>
            <Eye aria-hidden="true" />
            Show
          </button>
        )}
        {!answer.hidden && (
          <button type="button" disabled={pending} onClick={() => set(false)} className={button({ variant: "secondary", size: "sm" })}>
            <EyeOff aria-hidden="true" />
            Hide
          </button>
        )}
        {error && (
          <span role="alert" className="text-xs font-semibold text-bad">
            {error}
          </span>
        )}
      </span>
    </li>
  );
}
