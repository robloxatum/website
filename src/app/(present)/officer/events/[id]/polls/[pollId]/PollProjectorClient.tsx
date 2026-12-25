"use client";

import { BarChart3, Check, Eye, EyeOff, Lightbulb } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { pollAction } from "@/app/(officer)/officer/actions";
import { PollResults } from "@/components/polls/PollResults";
import { ProjectorShell } from "@/components/present/ProjectorShell";
import { button } from "@/components/ui/styles";
import { attempt } from "@/lib/attempt";
import { kindLabel, starLabel, type PollResultRow } from "@/lib/live-polls";
import { readPollResults } from "@/lib/panel-reads";
import { loadClient } from "@/lib/supabase/client-lazy";
import { useLiveTopics, useRefresh } from "@/lib/use-live-topics";
import { loadProjectorPoll, type ProjectorPoll } from "./load";

/**
 * Projector view for one poll: the question and its options. A closed poll
 * opens on its results. Until then RESULTS ARE HIDDEN until an officer taps
 * Show results here (and again on every load), so nothing reaches the screen by
 * accident. Shown: a bar per option once voting is over
 * (or live, if the poll was set to), from 5 voters.
 * Quiz: Reveal answer turns the correct option green with a check.
 * Live: an empty "changed" on poll-results:<event id> (officers only), then a
 * re-read. Plain text only.
 */
export function PollProjectorClient({ eventId, eventTitle, initial, initialResults }: { eventId: string; eventTitle: string; initial: ProjectorPoll; initialResults: PollResultRow[] | null }) {
  const [poll, setPoll] = useState<ProjectorPoll | null>(initial);
  const [results, setResults] = useState(initialResults);
  const [shown, setShown] = useState(initial.status === "closed");
  // What reload() reads (a click changes it before the re-render).
  const shownRef = useRef(shown);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const reload = useRefresh(
    useCallback(async (isNewest) => {
      const supabase = await loadClient();
      const next = await loadProjectorPoll(supabase, eventId, initial.id);
      // Counts are read only while they're on screen.
      const rows = next && shownRef.current ? await readPollResults(supabase, initial.id) : null;
      if (!isNewest()) return;
      setPoll(next);
      setResults(rows);
    }, [eventId, initial.id]),
  );

  useLiveTopics([`poll-results:${eventId}`], () => void reload(), 10_000, initial.status === "closed" && !initialResults);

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

  const canReveal = poll?.kind === "quiz" && poll.status !== "draft" && !poll.revealed;

  return (
    <ProjectorShell
      exitHref={`/officer/events/${eventId}?tab=polls`}
      actions={
        poll && (
          <>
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
                className={button({ size: "sm" })}
                aria-label="Reveal answer"
              >
                <Lightbulb aria-hidden="true" />
                <span className="hidden sm:inline">Reveal answer</span>
              </button>
            )}
            <button
              type="button"
              aria-pressed={shown}
              onClick={() => {
                shownRef.current = !shown;
                setShown(!shown);
                if (shown) setResults(null);
                void reload();
              }}
              className={button({ variant: shown ? "secondary" : "primary", size: "sm" })}
              aria-label={shown ? "Hide results" : "Show results"}
            >
              {shown ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
              <span className="hidden sm:inline">{shown ? "Hide results" : "Show results"}</span>
            </button>
          </>
        )
      }
    >
      <div className="mx-auto mt-2 w-full max-w-6xl shrink-0 text-center sm:mt-6">
        <p className="text-sm text-fg-2 sm:text-2xl">
          {eventTitle}
          {poll && <span className="text-fg-3"> · {kindLabel(poll.kind)}</span>}
        </p>
        {poll ? (
          <h1 className="mt-1 text-2xl leading-tight break-words text-maize sm:mt-2 sm:text-6xl">{poll.question}</h1>
        ) : (
          <h1 className="mt-1 flex items-center justify-center gap-3 text-2xl text-maize sm:mt-2 sm:text-5xl">
            <BarChart3 aria-hidden="true" className="size-8 sm:size-10" />
            This poll was deleted
          </h1>
        )}
        {error && (
          <p role="alert" className="mt-2 text-base font-semibold text-bad sm:text-xl">
            {error}
          </p>
        )}
      </div>

      {/* Options or results scroll in their own area; the top bar and question stay put. */}
      {poll && (
        <div className="mx-auto mt-4 min-h-0 w-full max-w-5xl flex-1 overflow-y-auto overscroll-contain sm:mt-8" data-testid="poll-body">
          {shown && results ? (
            <PollResults kind={poll.kind} rows={results} status={poll.status} live={poll.live_results} revealed={poll.revealed} big />
          ) : (
            <Options poll={poll} loading={shown} />
          )}
        </div>
      )}
    </ProjectorShell>
  );
}

/** The options without any counts (results hidden). A revealed quiz's answer is green with a check. */
function Options({ poll, loading }: { poll: ProjectorPoll; loading: boolean }) {
  return (
    <>
      <ul className="grid gap-2 sm:grid-cols-2 sm:gap-4" aria-label="Options">
        {poll.options.map((o) => {
          const correct = poll.revealed && o.position === poll.correct_position;
          return (
            <li
              key={o.id}
              data-correct={correct || undefined}
              className={`flex items-center justify-center gap-2 rounded-3xl border px-4 py-3 text-center font-display text-xl leading-snug font-extrabold break-words sm:px-6 sm:py-5 sm:text-4xl ${
                correct ? "border-ok bg-ok/15 text-ok" : "border-line bg-surface text-fg"
              }`}
            >
              {correct && <Check aria-label="Correct" className="size-6 shrink-0 sm:size-10" />}
              <span className="min-w-0">{poll.kind === "rating" ? starLabel(o.position) : o.text}</span>
            </li>
          );
        })}
      </ul>
      <p className="mt-4 text-center text-base text-fg-2 sm:mt-6 sm:text-2xl">
        {poll.status === "draft" ? "Not open yet." : poll.status === "open" ? "Voting is open." : "Voting is closed."}
        {loading ? " Loading results…" : poll.status === "closed" && " Results are coming up."}
      </p>
    </>
  );
}
