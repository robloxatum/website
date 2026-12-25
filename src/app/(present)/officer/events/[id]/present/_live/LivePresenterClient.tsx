"use client";

import { BarChart3, Eye, EyeOff, Lightbulb, MessageCircleQuestion } from "lucide-react";
import { useCallback, useRef, useState, useTransition } from "react";
import { pollAction } from "@/app/(officer)/officer/actions";
import { offText, useCheckinFlags } from "@/app/(officer)/officer/_components/CheckinControls";
import { PollResults } from "@/components/polls/PollResults";
import { useCheckinLive, useRotatingCode, useWakeLock } from "@/components/present/checkin-live";
import { FitBox } from "@/components/present/FitBox";
import { CheckinStrip, ITEM_COLUMN, itemTitle as title, Kicker, Options } from "@/components/present/LiveParts";
import { useHideCount, useKeyShortcut, writeHideCount } from "@/components/present/hide-count";
import { ProjectorShell } from "@/components/present/ProjectorShell";
import { PackedWordCloud } from "@/components/questions/PackedWordCloud";
import { button } from "@/components/ui/styles";
import { attempt } from "@/lib/attempt";
import { kindLabel, type PollResultRow } from "@/lib/live-polls";
import { ANSWER_MAX, projectorAnswers } from "@/lib/live-questions";
import { readAnswers, readPollResults } from "@/lib/panel-reads";
import { loadClient } from "@/lib/supabase/client-lazy";
import { useLiveTopics, useRefresh } from "@/lib/use-live-topics";
import { loadProjectorPoll, type ProjectorPoll } from "../../polls/[pollId]/load";
import { loadPresenterQuestion, type PresenterBase, type PresenterQuestion } from "./types";

export type PresenterItem =
  | { type: "question"; id: string; initial: PresenterQuestion | null }
  | { type: "poll"; id: string; initial: ProjectorPoll | null };

type State =
  | { type: "question"; question: PresenterQuestion | null; cloud: string[] | null }
  | { type: "poll"; poll: ProjectorPoll | null; results: PollResultRow[] | null };

/**
 * Full-screen presenter for one live question or poll (officers only). Left:
 * the check-in QR and code (smaller than on the Present page) and how to
 * answer, so late arrivals can still join in. Right: the question or poll,
 * big, with its options (a quiz's answer is never marked) or, for a text
 * question, how to answer.
 *
 * RESULTS ARE HIDDEN until an officer turns on Show results (button or R),
 * and again every time the view loads; counts and answers are only read while
 * they're on screen. Then: the bars, stars or quiz bars exactly as officers
 * see them (with Reveal answer), or for a text question a packed word cloud
 * (d3-cloud) of the answers an officer tapped Show, filling the column. Live: the same empty "changed" broadcasts
 * the officer page listens to, then a re-read. Closed or deleted while on
 * screen: it says so. Everything fits one screen (FitBox), with no scrolling.
 */
export function LivePresenterClient({ base, item }: { base: PresenterBase; item: PresenterItem }) {
  const { eventId } = base;
  const [state, setState] = useState<State>(() =>
    item.type === "question" ? { type: "question", question: item.initial, cloud: null } : { type: "poll", poll: item.initial, results: null },
  );
  const [shown, setShown] = useState(false);
  // What reload() reads (a toggle changes it before the re-render).
  const shownRef = useRef(false);

  const reload = useRefresh(
    useCallback(async (isNewest) => {
      const supabase = await loadClient();
      if (item.type === "question") {
        const question = await loadPresenterQuestion(supabase, eventId, item.id);
        // Answers are read only while results are on screen, and only Shown ones are used.
        const rows = question && shownRef.current ? await readAnswers(supabase, item.id) : null;
        if (!isNewest()) return;
        setState({ type: "question", question, cloud: rows && projectorAnswers(rows).cloud });
      } else {
        const poll = await loadProjectorPoll(supabase, eventId, item.id);
        // Counts are read only while they're on screen.
        const rows = poll && shownRef.current ? await readPollResults(supabase, item.id) : null;
        if (!isNewest()) return;
        setState({ type: "poll", poll, results: rows });
      }
    }, [eventId, item.type, item.id]),
  );

  useLiveTopics(item.type === "question" ? [`question:${eventId}`, `answers:${eventId}`] : [`poll-results:${eventId}`], () => void reload(), 10_000);
  useWakeLock();

  const removed = state.type === "question" ? !state.question : !state.poll;
  const over = state.type === "question" ? !state.question?.is_open : state.poll?.status === "closed" || !state.poll;
  const toggleResults = useCallback(() => {
    if (removed) return;
    shownRef.current = !shownRef.current;
    setShown(shownRef.current);
    if (!shownRef.current) setState((s) => (s.type === "question" ? { ...s, cloud: null } : { ...s, results: null }));
    void reload();
  }, [removed, reload]);
  useKeyShortcut("r", toggleResults);

  const countHidden = useHideCount();
  useKeyShortcut("h", useCallback(() => writeHideCount(!countHidden), [countHidden]));

  return (
    <ProjectorShell
      exitHref={`/officer/events/${eventId}`}
      actions={
        <>
          {/* Phones: icons only (the labels stay for screen readers). */}
          <button
            type="button"
            aria-pressed={shown}
            aria-keyshortcuts="r"
            title="Show results (R)"
            disabled={removed}
            onClick={toggleResults}
            className={button({ variant: shown ? "primary" : "secondary", size: "sm", className: "max-sm:w-11 max-sm:px-0" })}
          >
            <BarChart3 aria-hidden="true" />
            <span className="max-sm:sr-only">Show results</span>
          </button>
          <button
            type="button"
            onClick={() => writeHideCount(!countHidden)}
            aria-keyshortcuts="h"
            title={`${countHidden ? "Show" : "Hide"} count (H)`}
            className={button({ variant: "secondary", size: "sm", className: "max-sm:w-11 max-sm:px-0" })}
          >
            {countHidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
            <span className="max-sm:sr-only">{countHidden ? "Show count" : "Hide count"}</span>
          </button>
        </>
      }
    >
      {/* Phones: the check-in strip above the item. Wider: two columns, check-in the narrower. */}
      <div className="mt-3 flex min-h-0 flex-1 flex-col gap-3 sm:mt-6 sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,2.4fr)] sm:grid-rows-[minmax(0,1fr)] sm:gap-10">
        <FitBox className="shrink-0 max-sm:max-h-[26%] sm:h-full" testId="presenter-checkin">
          <CheckinSide base={base} countHidden={countHidden} over={over} />
        </FitBox>
        {state.type === "question" && state.question && shown ? (
          // The word cloud fills the column under the title (it packs itself to fit).
          <div className={`flex min-h-0 flex-col ${ITEM_COLUMN}`} data-testid="presenter-item">
            <FitBox className="max-h-[45%] shrink-0">
              <QuestionHeader question={state.question} shown eventTitle={base.eventTitle} />
            </FitBox>
            <div className="mt-3 min-h-0 flex-1 sm:mt-6" data-testid="presenter-body">
              {state.cloud ? (
                <PackedWordCloud texts={state.cloud} seed={state.question.id} empty="Words from the answers will show up here." />
              ) : (
                <Loading />
              )}
            </div>
          </div>
        ) : (
          <FitBox className={ITEM_COLUMN} testId="presenter-item">
            {state.type === "question" ? <QuestionSide state={state} shown={shown} eventTitle={base.eventTitle} /> : <PollSide state={state} shown={shown} eventTitle={base.eventTitle} reload={reload} />}
          </FitBox>
        )}
      </div>
    </ProjectorShell>
  );
}

/** The check-in side, live. */
function CheckinSide({ base, countHidden, over }: { base: PresenterBase; countHidden: boolean; over: boolean }) {
  const { flags, setFlags, isOpen } = useCheckinFlags(base.eventId, base.initialFlags);
  const { count, bump } = useCheckinLive(base.eventId, base.initialCount, setFlags);
  const code = useRotatingCode(base.eventId, base.code);
  return (
    <CheckinStrip
      code={isOpen ? code : null}
      checkinUrl={base.checkinUrl}
      closedText={offText(flags.state) ?? "Check-in closed"}
      count={countHidden ? null : count}
      bump={bump}
      over={over}
    />
  );
}

function Removed({ what, Icon }: { what: string; Icon: typeof MessageCircleQuestion }) {
  return (
    <h1 className="flex items-center gap-3 font-display text-2xl font-extrabold text-fg-2 sm:text-5xl">
      <Icon aria-hidden="true" className="size-8 shrink-0 sm:size-12" />
      {what}
    </h1>
  );
}


function QuestionHeader({ question, shown, eventTitle }: { question: PresenterQuestion; shown: boolean; eventTitle: string }) {
  return (
    <>
      <Kicker eventTitle={eventTitle} kind="Live question" status={question.is_open ? "Open" : "Closed"} />
      <h1 className={title(shown)}>{question.text}</h1>
    </>
  );
}

/** Results off: the question and how to answer. (Results on is the word cloud, laid out above.) */
function QuestionSide({ state, shown, eventTitle }: { state: Extract<State, { type: "question" }>; shown: boolean; eventTitle: string }) {
  const q = state.question;
  if (!q) return <Removed what="This question was removed" Icon={MessageCircleQuestion} />;
  return (
    <div>
      <QuestionHeader question={q} shown={shown} eventTitle={eventTitle} />
      <div className="mt-3 sm:mt-8" data-testid="presenter-body">
        <p className="rounded-3xl border border-line bg-surface px-5 py-4 text-center font-display text-xl font-extrabold text-fg sm:px-8 sm:py-8 sm:text-4xl">
          {q.is_open ? <>Type your answer on your phone (up to {ANSWER_MAX} characters)</> : "Answers are closed. Thanks!"}
        </p>
      </div>
    </div>
  );
}

function PollSide({ state, shown, eventTitle, reload }: { state: Extract<State, { type: "poll" }>; shown: boolean; eventTitle: string; reload: () => Promise<void> }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const poll = state.poll;
  if (!poll) return <Removed what="This poll was removed" Icon={BarChart3} />;
  const status = poll.status === "open" ? "Open" : poll.status === "closed" ? "Closed" : "Not open yet";
  const canReveal = poll.kind === "quiz" && poll.status !== "draft" && !poll.revealed;

  return (
    <div>
      <Kicker eventTitle={eventTitle} kind={kindLabel(poll.kind)} status={status} />
      <h1 className={title(shown)}>{poll.question}</h1>
      <div className="mt-3 sm:mt-8" data-testid="presenter-body">
        {!shown ? (
          <Options kind={poll.kind} options={poll.options} />
        ) : !state.results ? (
          <Loading />
        ) : (
          <>
            <PollResults kind={poll.kind} rows={state.results} status={poll.status} live={poll.live_results} revealed={poll.revealed} big />
            {canReveal && (
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  setError(null);
                  start(async () => {
                    const res = await attempt(() => pollAction(poll.id, "reveal"));
                    if (res.error) setError(res.error);
                    await reload();
                  });
                }}
                className={button({ className: "mt-4 sm:mt-6" })}
              >
                <Lightbulb aria-hidden="true" />
                Reveal answer
              </button>
            )}
            {error && (
              <p role="alert" className="mt-2 text-base font-semibold text-bad sm:text-xl">
                {error}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Loading() {
  return <p className="text-center text-lg text-fg-2 sm:text-3xl">Loading results…</p>;
}
