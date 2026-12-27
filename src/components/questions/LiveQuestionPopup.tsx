"use client";

import { CircleCheck, MessageCircleQuestion, Send, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import { button, field } from "@/components/ui/styles";
import { answerQuestion } from "@/app/(main)/checkin/actions";
import { PollCard } from "@/components/polls/PollCard";
import { providePresence, publishPresence, useMyPresence } from "@/components/presence/presence-store";
import { RollCallCard } from "@/components/presence/RollCallCard";
import { WinPopupCard } from "@/components/raffle/WinCard";
import { publishWins, useMyWins } from "@/components/raffle/wins-store";
import { attempt } from "@/lib/attempt";
import type { OpenPoll } from "@/lib/live-polls";
import { ANSWER_MAX, counter, type OpenQuestion } from "@/lib/live-questions";
import { publishWaiting } from "./waiting-store";
import { usePopupsHeld } from "@/lib/popup-hold";
import type { MyPresence } from "@/lib/presence";
import { dropOldPicks, quizAnswerSeen, wasQuizAnswerSeen } from "@/lib/quiz-picks";
import { wasWinSeen, winSeen, type MyWin } from "@/lib/raffle-wins";
import { loadClient } from "@/lib/supabase/client-lazy";
import { CHECKED_IN_EVENT } from "@/lib/teams";
import { useLiveTopics, useRefresh } from "@/lib/use-live-topics";

/**
 * The live popup on the Check In / Play tab: roll calls, raffle wins, live
 * questions and live polls, one at a time, in that order.
 *
 * Roll calls: "Still here?" at events you're checked in to
 * (public.my_event_presence(), live on rollcall:<event id>). The card on Play
 * shows the same rows (presence-store).
 *
 * Raffle wins: "You won!" once the win is announced (public.my_raffle_wins(),
 * live on wins:<your id>). Closed once, it's only on Play (wins-store).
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
export function LiveQuestionPopup({ userId, eventIds }: { userId: string; eventIds: string[] }) {
  const [questions, setQuestions] = useState<OpenQuestion[]>([]);
  // Questions you closed with "Not now" (then they're on Play; a reload asks again), and the one you just answered.
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const [sentId, setSentId] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  const reload = useRefresh(
    useCallback(async (isNewest) => {
      const supabase = await loadClient();
      const { data, error } = await supabase.rpc("my_open_questions");
      if (!error && Array.isArray(data) && isNewest()) setQuestions(data as OpenQuestion[]);
    }, []),
  );

  const topics = [...eventIds, ...questions.map((q) => q.event_id)].map((id) => `question:${id}`);
  useLiveTopics(topics, () => void reload(), 30_000, true);

  // Polls. A dismissed poll comes back once if its quiz answer is revealed.
  const [polls, setPolls] = useState<OpenPoll[]>([]);
  const [dismissedPolls, setDismissedPolls] = useState<Set<string>>(() => new Set());
  const [votedId, setVotedId] = useState<string | null>(null);
  const reloadPolls = useRefresh(
    useCallback(async (isNewest) => {
      const supabase = await loadClient();
      const { data, error } = await supabase.rpc("my_open_polls");
      if (!error && Array.isArray(data) && isNewest()) {
        // A quiz answer they've already seen doesn't come back after a reload.
        setPolls((data as OpenPoll[]).filter((p) => !(p.revealed && wasQuizAnswerSeen(p.poll_id))));
      }
    }, []),
  );
  useEffect(dropOldPicks, []);
  const pollTopics = [...eventIds, ...polls.map((p) => p.event_id)].map((id) => `poll:${id}`);
  useLiveTopics(pollTopics, () => void reloadPolls(), 30_000, true);

  // Roll calls. Each one asks once: "Not now" leaves the card on Play.
  const presence = useMyPresence();
  const [dismissedCalls, setDismissedCalls] = useState<Set<string>>(() => new Set());
  const [answeredCall, setAnsweredCall] = useState<MyPresence | null>(null);
  const reloadPresence = useRefresh(
    useCallback(async (isNewest) => {
      const supabase = await loadClient();
      const { data, error } = await supabase.rpc("my_event_presence");
      if (!error && Array.isArray(data) && isNewest()) publishPresence(data as MyPresence[]);
    }, []),
  );
  useEffect(() => providePresence(reloadPresence), [reloadPresence]);
  useLiveTopics(eventIds.map((id) => `rollcall:${id}`), () => void reloadPresence(), 30_000, true);
  // Right after a check-in here, and when a roll call runs out.
  useEffect(() => {
    const onCheckedIn = () => void reloadPresence();
    window.addEventListener(CHECKED_IN_EVENT, onCheckedIn);
    return () => window.removeEventListener(CHECKED_IN_EVENT, onCheckedIn);
  }, [reloadPresence]);
  useEffect(() => {
    const ends = presence.flatMap((r) => (r.roll_call_ends_in ? [r.roll_call_ends_in] : []));
    if (!ends.length) return;
    const t = setTimeout(() => void reloadPresence(), Math.min(...ends) * 1000 + 500);
    return () => clearTimeout(t);
  }, [presence, reloadPresence]);

  // Raffle wins: yours only, so it's told apart from everyone else's by the topic.
  const wins = useMyWins();
  const [closedWins, setClosedWins] = useState<Set<string>>(() => new Set());
  const reloadWins = useRefresh(
    useCallback(async (isNewest) => {
      const supabase = await loadClient();
      const { data, error } = await supabase.rpc("my_raffle_wins");
      if (error || !Array.isArray(data) || !isNewest()) return;
      const rows = data as MyWin[];
      setClosedWins((s) => new Set([...s, ...rows.map((w) => w.draw_id).filter(wasWinSeen)]));
      publishWins(rows);
    }, []),
  );
  useLiveTopics([`wins:${userId}`], () => void reloadWins(), 30_000, true);
  useEffect(() => () => publishWins([]), []);

  const callKey = (r: MyPresence) => `${r.event_id}:${r.roll_call_started_at}`;
  const call = answeredCall ?? presence.find((r) => r.state === "waiting" && r.roll_call_started_at && !dismissedCalls.has(callKey(r))) ?? null;
  const dismissCall = (r: MyPresence) => {
    setDismissedCalls((s) => new Set(s).add(callKey(r)));
    setAnsweredCall(null);
  };

  const win = call ? null : (wins.find((w) => !closedWins.has(w.draw_id)) ?? null);
  const closeWin = (w: MyWin) => {
    winSeen(w.draw_id);
    setClosedWins((s) => new Set(s).add(w.draw_id));
  };

  const pollKey = (p: OpenPoll) => `${p.poll_id}:${p.revealed ? "revealed" : "vote"}`;
  const question = call || win
    ? null
    : (questions.find((q) => q.question_id === sentId) ??
      questions.find((q) => !q.answered && !dismissed.has(q.question_id)) ??
      null);
  const poll = call || win || question
    ? null
    : (polls.find((p) => p.poll_id === votedId && !p.revealed && !dismissedPolls.has(pollKey(p))) ??
      polls.find((p) => !p.voted && !p.revealed && !dismissedPolls.has(pollKey(p))) ??
      polls.find((p) => p.revealed && p.voted && !dismissedPolls.has(pollKey(p))) ??
      null);
  // Closed with "Not now", but still open: Play lists them, and brings them back.
  useEffect(() => {
    publishWaiting(
      [
        ...questions.filter((q) => !q.answered && dismissed.has(q.question_id)).map((q) => ({ key: q.question_id, kind: "question" as const, text: q.text })),
        ...polls.filter((p) => !p.voted && !p.revealed && dismissedPolls.has(`${p.poll_id}:vote`)).map((p) => ({ key: `${p.poll_id}:vote`, kind: "poll" as const, text: p.question })),
      ],
      (key) => {
        const without = (s: Set<string>) => new Set([...s].filter((k) => k !== key));
        setDismissed(without);
        setDismissedPolls(without);
      },
    );
  }, [questions, dismissed, polls, dismissedPolls]);
  useEffect(() => () => publishWaiting([], () => {}), []);

  // The result of a check-in stays on screen until they leave it.
  const held = usePopupsHeld();
  const currentKey = held ? null : call ? `r:${callKey(call)}` : win ? `w:${win.draw_id}` : question ? `q:${question.question_id}` : poll ? `p:${pollKey(poll)}` : null;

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
    const first = d.querySelector<HTMLElement>("input:not(:disabled), [data-first]") ?? d.querySelector<HTMLButtonElement>("button");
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
      aria-labelledby={call ? "roll-call-title" : win ? "raffle-win-title" : poll ? "live-poll-title" : "live-question-title"}
      onCancel={(e) => {
        e.preventDefault(); // Esc: "Not now", handled here so React state stays in step
        if (call) dismissCall(call);
        else if (win) closeWin(win);
        else if (question) dismiss(question.question_id);
        else if (poll) dismissPoll(poll);
      }}
      className="m-auto w-[min(92vw,28rem)] rounded-2xl border border-maize/50 bg-surface p-0 text-fg shadow-lift backdrop:bg-black/70 motion-safe:animate-rise"
    >
      {call && (
        <RollCallCard key={callKey(call)} row={call} sent={answeredCall === call} onSent={() => setAnsweredCall(call)} onClose={() => dismissCall(call)} />
      )}
      {win && <WinPopupCard key={win.draw_id} win={win} onClose={() => closeWin(win)} />}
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
              const res = await attempt(() => answerQuestion(question.question_id, text));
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
