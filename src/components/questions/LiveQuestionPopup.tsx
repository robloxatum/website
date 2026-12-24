"use client";

import { CircleCheck, MessageCircleQuestion, Send, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import { button, field } from "@/components/ui/styles";
import { answerQuestion } from "@/app/(main)/checkin/actions";
import { PollCard } from "@/components/polls/PollCard";
import type { OpenPoll } from "@/lib/live-polls";
import { ANSWER_MAX, counter, type OpenQuestion } from "@/lib/live-questions";
import { dropOldPicks, quizAnswerSeen, wasQuizAnswerSeen } from "@/lib/quiz-picks";
import { loadClient } from "@/lib/supabase/client-lazy";
import { useLiveTopics, useNewestOnly } from "@/lib/use-live-topics";

/**
 * The live popup on the Check In / Play tab: live questions and live polls,
 * one at a time (a question first).
 *
 * Questions: open questions at events you're checked in to
 * (public.my_open_questions()) pop up right away; you send ONE answer (up to 50
 * characters, anonymous), then see "Sent! Thanks." and aren't asked again.
 *
 * Polls: open polls there (public.my_open_polls()) pop up the same way; you
 * vote ONCE and see "Vote received", never results. When a quiz's answer is
 * revealed, it pops up again to say "Correct!" or "Not quite" (for 5 minutes,
 * even if the quiz was closed; a poll you can still vote in goes first).
 *
 * When an officer closes either one it disappears, live: an empty "changed" on
 * question:<event id> or poll:<event id> (only members checked in to that
 * event, and officers, may listen), then a re-read.
 *
 * `eventIds`: events you're checked in to that haven't ended, to listen to.
 */
export function LiveQuestionPopup({ eventIds }: { eventIds: string[] }) {
  const [questions, setQuestions] = useState<OpenQuestion[]>([]);
  // Questions you closed with "Not now" (until you reload), and the one you just answered.
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const [sentId, setSentId] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  const begin = useNewestOnly();
  const reload = useCallback(async () => {
    const isNewest = begin();
    const supabase = await loadClient();
    const { data, error } = await supabase.rpc("my_open_questions");
    if (!error && Array.isArray(data) && isNewest()) setQuestions(data as OpenQuestion[]);
  }, [begin]);

  const topics = [...eventIds, ...questions.map((q) => q.event_id)].map((id) => `question:${id}`);
  useLiveTopics(topics, () => void reload(), 30_000, true);

  // Polls. A dismissed poll comes back once if its quiz answer is revealed.
  const [polls, setPolls] = useState<OpenPoll[]>([]);
  const [dismissedPolls, setDismissedPolls] = useState<Set<string>>(() => new Set());
  const [votedId, setVotedId] = useState<string | null>(null);
  const beginPolls = useNewestOnly();
  const reloadPolls = useCallback(async () => {
    const isNewest = beginPolls();
    const supabase = await loadClient();
    const { data, error } = await supabase.rpc("my_open_polls");
    if (!error && Array.isArray(data) && isNewest()) {
      // A quiz answer they've already seen doesn't come back after a reload.
      setPolls((data as OpenPoll[]).filter((p) => !(p.revealed && wasQuizAnswerSeen(p.poll_id))));
    }
  }, [beginPolls]);
  useEffect(dropOldPicks, []);
  const pollTopics = [...eventIds, ...polls.map((p) => p.event_id)].map((id) => `poll:${id}`);
  useLiveTopics(pollTopics, () => void reloadPolls(), 30_000, true);

  const pollKey = (p: OpenPoll) => `${p.poll_id}:${p.revealed ? "revealed" : "vote"}`;
  const question =
    questions.find((q) => q.question_id === sentId) ??
    questions.find((q) => !q.answered && !dismissed.has(q.question_id)) ??
    null;
  const poll = question
    ? null
    : (polls.find((p) => p.poll_id === votedId && !p.revealed && !dismissedPolls.has(pollKey(p))) ??
      polls.find((p) => !p.voted && !p.revealed && !dismissedPolls.has(pollKey(p))) ??
      polls.find((p) => p.revealed && p.voted && !dismissedPolls.has(pollKey(p))) ??
      null);
  const currentKey = question ? `q:${question.question_id}` : poll ? `p:${pollKey(poll)}` : null;

  // Open as a modal (focus moves in, Esc works, the page behind is inert); close when it goes away.
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (!currentKey) {
      if (d.open) d.close();
      return;
    }
    if (!d.open) d.showModal();
    // showModal() focuses the first button (Not now); start in the answer box
    // or on the first option instead (also when one card follows another).
    const first = d.querySelector<HTMLInputElement>("input:not(:disabled)") ?? d.querySelector<HTMLButtonElement>("button");
    first?.focus();
  }, [currentKey]);

  // Next keeps visited pages mounted but hidden: never leave a hidden modal
  // open (it would make the visible page inert). Re-opens when shown again.
  useLayoutEffect(() => {
    const d = dialog.current;
    return () => d?.close();
  }, []);

  const dismiss = (id: string) => {
    setDismissed((s) => new Set(s).add(id));
    if (sentId === id) setSentId(null);
  };
  const dismissPoll = (p: OpenPoll) => {
    if (p.revealed) quizAnswerSeen(p.poll_id);
    setDismissedPolls((s) => new Set(s).add(pollKey(p)));
    if (votedId === p.poll_id && !p.revealed) setVotedId(null);
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby={poll ? "live-poll-title" : "live-question-title"}
      onCancel={(e) => {
        e.preventDefault(); // Esc: "Not now", handled here so React state stays in step
        if (question) dismiss(question.question_id);
        else if (poll) dismissPoll(poll);
      }}
      className="m-auto w-[min(92vw,28rem)] rounded-2xl border border-maize/50 bg-surface p-0 text-fg shadow-lift backdrop:bg-black/70 motion-safe:animate-rise"
    >
      {question && (
        <QuestionCard
          key={question.question_id}
          question={question}
          sent={sentId === question.question_id}
          onSent={() => {
            setSentId(question.question_id);
            setQuestions((qs) => qs.map((q) => (q.question_id === question.question_id ? { ...q, answered: true } : q)));
          }}
          onGone={() => void reload()}
          onClose={() => dismiss(question.question_id)}
        />
      )}
      {poll && (
        <PollCard
          key={pollKey(poll)}
          poll={poll}
          sent={votedId === poll.poll_id}
          onSent={() => {
            setVotedId(poll.poll_id);
            setPolls((ps) => ps.map((p) => (p.poll_id === poll.poll_id ? { ...p, voted: true } : p)));
          }}
          onGone={() => void reloadPolls()}
          onClose={() => dismissPoll(poll)}
        />
      )}
    </dialog>
  );
}

function QuestionCard({
  question,
  sent,
  onSent,
  onGone,
  onClose,
}: {
  question: OpenQuestion;
  sent: boolean;
  onSent: () => void;
  onGone: () => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const id = useId();
  const count = counter(text, ANSWER_MAX);

  return (
    <div className="p-5 sm:p-6">
      <div className="flex items-start justify-between gap-3">
        <p className="flex items-center gap-2 text-xs font-semibold tracking-[0.15em] text-maize uppercase">
          <MessageCircleQuestion aria-hidden="true" className="size-4" />
          Live question · {question.event_title}
        </p>
        <button type="button" onClick={onClose} className={button({ variant: "ghost", size: "sm", className: "-mt-2 -mr-2 px-2" })} aria-label={sent ? "Close" : "Not now"}>
          <X aria-hidden="true" />
        </button>
      </div>
      <h2 id="live-question-title" className="mt-2 text-2xl leading-snug break-words text-fg">
        {question.text}
      </h2>

      {sent ? (
        <div className="mt-5 space-y-4 text-center" role="status">
          <p className="flex items-center justify-center gap-2 font-display text-2xl font-extrabold text-ok">
            <CircleCheck aria-hidden="true" className="size-7" />
            Sent! Thanks.
          </p>
          <button type="button" autoFocus onClick={onClose} className={button({ variant: "secondary", full: true })}>
            Done
          </button>
        </div>
      ) : (
        <form
          className="mt-5 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            start(async () => {
              const res = await answerQuestion(question.question_id, text);
              if (res.ok || res.already) return onSent();
              setError(res.error ?? "Couldn't send your answer. Please try again.");
              if (res.closed) onGone();
            });
          }}
        >
          <label htmlFor={id} className="sr-only">
            Your answer
          </label>
          <input
            id={id}
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={ANSWER_MAX}
            required
            autoComplete="off"
            placeholder="Your answer"
            className={field}
            aria-describedby={`${id}-count ${id}-note${error ? ` ${id}-error` : ""}`}
          />
          <div className="flex items-center justify-between gap-3 text-xs">
            <span id={`${id}-note`} className="text-fg-3">
              Anonymous. One answer each.
            </span>
            <span id={`${id}-count`} className={`tabular-nums ${count.left <= 5 ? "font-semibold text-maize" : "text-fg-3"}`}>
              {count.label}
            </span>
          </div>
          <button type="submit" disabled={pending || !text.trim()} className={button({ size: "lg", full: true })}>
            <Send aria-hidden="true" />
            {pending ? "Sending…" : "Send"}
          </button>
          {error && (
            <p id={`${id}-error`} role="alert" className="text-sm font-semibold text-bad">
              {error}
            </p>
          )}
        </form>
      )}
    </div>
  );
}
