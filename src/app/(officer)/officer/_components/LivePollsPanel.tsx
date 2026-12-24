"use client";

import { BarChart3, Eye, MonitorPlay, Play, Plus, Presentation, Square, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useActionState, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import { PollResults } from "@/components/polls/PollResults";
import { button, card, field, label } from "@/components/ui/styles";
import {
  kindLabel,
  POLL_COLUMNS,
  POLL_KINDS,
  POLL_OPTION_MAX,
  POLL_OPTIONS_MAX,
  POLL_OPTIONS_MIN,
  POLL_QUESTION_MAX,
  type PollKind,
  type PollResultRow,
} from "@/lib/live-polls";
import { loadClient } from "@/lib/supabase/client-lazy";
import { useLiveTopics, useNewestOnly } from "@/lib/use-live-topics";
import { createPoll, pollAction, setPollLiveResults, type PollFormState } from "../actions";
import { SectionIntro } from "./SectionIntro";
import type { EventPollRow } from "../data";

/**
 * Live polls on the officer event page: create one (a draft), Open it (one
 * open poll per event), see how many voted, Reveal a quiz's answer, Close (then
 * the results show, from 5 voters; or while voting with Show results live),
 * Delete. "Present results" opens the projector view, where results stay
 * hidden until you show them there.
 *
 * Results are counts only: nothing here has (or could get) who voted, or who
 * picked what. Everything is rendered as plain text.
 */
export function LivePollsPanel({ eventId, initial }: { eventId: string; initial: EventPollRow[] }) {
  const [polls, setPolls] = useState(initial);

  const begin = useNewestOnly();
  const reload = useCallback(async () => {
    const isNewest = begin();
    const supabase = await loadClient();
    const { data } = await supabase.from("event_polls").select(POLL_COLUMNS).eq("event_id", eventId).order("created_at", { ascending: false });
    if (!Array.isArray(data)) return;
    const withResults = await Promise.all(
      data.map(async (p) => {
        const { data: rows } = await supabase.rpc("event_poll_results", { p_poll_id: p.id });
        return { ...(p as Omit<EventPollRow, "results">), results: Array.isArray(rows) ? (rows as PollResultRow[]) : [] };
      }),
    );
    if (isNewest()) setPolls(withResults);
  }, [eventId, begin]);

  // Officers only: a vote, or any poll change (empty messages; then a re-read).
  useLiveTopics([`poll-results:${eventId}`], () => void reload());

  const open = polls.find((p) => p.status === "open") ?? null;
  // Open first, then newest first.
  const list = open ? [open, ...polls.filter((p) => p !== open)] : polls;

  return (
    <section aria-labelledby="polls-title">
      <h2 id="polls-title" className="mb-1 flex items-center gap-2.5 text-xl text-fg">
        <BarChart3 aria-hidden="true" className="size-6 text-maize" />
        Live polls
      </h2>
      <SectionIntro about="live polls" summary="Members vote in a popup, anonymously.">
        Create a poll, then Open it: members checked in to this event get a popup to vote (once each). Votes are anonymous,
        even to officers. Results show when voting closes, if at least 5 people voted; turn on Show results live first to see
        them during voting (voters are told). Results reach the projector only if you open Present results.
      </SectionIntro>

      <div className="space-y-4">
        <div className={`${card} p-5`}>
          <CreatePollForm eventId={eventId} onCreated={reload} />
        </div>
        {list.map((p) => (
          <PollCard key={p.id} eventId={eventId} poll={p} otherOpen={!!open && open.id !== p.id} onChanged={reload} />
        ))}
      </div>
    </section>
  );
}

function CreatePollForm({ eventId, onCreated }: { eventId: string; onCreated: () => Promise<void> }) {
  const [state, action, pending] = useActionState<PollFormState, FormData>(async (prev, formData) => {
    const res = await createPoll(eventId, prev, formData);
    if (res.created) await onCreated();
    return res;
  }, {});
  // Reset after each poll is created (a new key mounts a fresh form).
  return <PollFields key={state.created ?? 0} state={state} action={action} pending={pending} />;
}

function PollFields({ state, action, pending }: { state: PollFormState; action: (fd: FormData) => void; pending: boolean }) {
  const draft = state.draft;
  const [question, setQuestion] = useState(draft?.question ?? "");
  const [kind, setKind] = useState<PollKind>(draft?.kind ?? "single");
  const [options, setOptions] = useState<string[]>(draft?.options.length ? draft.options : ["", ""]);
  const [maxPicks, setMaxPicks] = useState<string>(draft?.maxPicks ? String(draft.maxPicks) : "");
  const [correct, setCorrect] = useState<number | null>(draft?.correct ?? null);
  const id = useId();
  const usesOptions = kind !== "rating";

  const setOption = (i: number, v: string) => setOptions((o) => o.map((x, j) => (j === i ? v : x)));
  const removeOption = (i: number) => {
    setOptions((o) => o.filter((_, j) => j !== i));
    setCorrect((c) => (c === null ? null : c === i ? null : c > i ? c - 1 : c));
    setMaxPicks((m) => (m && Number(m) > options.length - 1 ? "" : m));
  };

  return (
    <form action={action} className="space-y-4" aria-label="Create poll">
      <h3 className="text-base font-bold text-fg">Create poll</h3>
      <div>
        <label htmlFor={`${id}-q`} className={label}>
          Poll question
        </label>
        <input
          id={`${id}-q`}
          name="question"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          required
          maxLength={POLL_QUESTION_MAX}
          placeholder="Which game should we play next?"
          autoComplete="off"
          className={field}
          aria-describedby={`${id}-q-count`}
        />
        <p id={`${id}-q-count`} className="mt-1 text-right text-xs text-fg-3 tabular-nums">
          {question.length} / {POLL_QUESTION_MAX}
        </p>
      </div>

      <fieldset>
        <legend className={label}>Type</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {POLL_KINDS.map((k) => (
            <label
              key={k.kind}
              className="flex min-h-11 cursor-pointer items-start gap-3 rounded-[10px] border border-line bg-bg-2 px-3 py-2.5 has-checked:border-maize has-checked:bg-maize/[0.06]"
            >
              <input
                type="radio"
                name="kind"
                value={k.kind}
                checked={kind === k.kind}
                onChange={() => setKind(k.kind)}
                className="mt-1 size-4 accent-maize"
              />
              <span>
                <span className="block text-sm font-semibold text-fg">{k.label}</span>
                <span className="block text-xs text-fg-3">{k.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {usesOptions ? (
        <fieldset className="space-y-2">
          <legend className={label}>
            Options <span className="font-normal text-fg-3">({POLL_OPTIONS_MIN} to {POLL_OPTIONS_MAX})</span>
          </legend>
          {kind === "quiz" && <p className="text-xs text-fg-3">Mark the correct one. Members never see it until you tap Reveal answer.</p>}
          {options.map((o, i) => (
            <div key={i} className="flex items-center gap-2">
              {kind === "quiz" && (
                <label className="flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 text-xs font-semibold text-fg-2">
                  <input
                    type="radio"
                    name="correct"
                    value={i}
                    checked={correct === i}
                    onChange={() => setCorrect(i)}
                    required
                    className="size-4 accent-ok"
                    aria-label={`Option ${i + 1} is correct`}
                  />
                  Correct
                </label>
              )}
              <input
                name="option"
                value={o}
                onChange={(e) => setOption(i, e.target.value)}
                required
                maxLength={POLL_OPTION_MAX}
                autoComplete="off"
                placeholder={`Option ${i + 1}`}
                aria-label={`Option ${i + 1}`}
                className={field}
              />
              {options.length > POLL_OPTIONS_MIN && (
                <button
                  type="button"
                  onClick={() => removeOption(i)}
                  className={button({ variant: "ghost", size: "sm", className: "shrink-0 px-2" })}
                  aria-label={`Remove option ${i + 1}`}
                >
                  <X aria-hidden="true" />
                </button>
              )}
            </div>
          ))}
          {options.length < POLL_OPTIONS_MAX && (
            <button type="button" onClick={() => setOptions((o) => [...o, ""])} className={button({ variant: "secondary", size: "sm" })}>
              <Plus aria-hidden="true" />
              Add option
            </button>
          )}
        </fieldset>
      ) : (
        <p className="rounded-[10px] border border-line/60 bg-bg-2 px-3 py-2.5 text-sm text-fg-2">
          Members tap 1 to 5 stars. You&apos;ll see the average and how many picked each.
        </p>
      )}

      {kind === "multiple" && (
        <div>
          <label htmlFor={`${id}-max`} className={label}>
            Max picks
          </label>
          <select id={`${id}-max`} name="max_picks" value={maxPicks} onChange={(e) => setMaxPicks(e.target.value)} className={`${field} sm:w-56`}>
            <option value="">Any number</option>
            {Array.from({ length: Math.max(0, options.length - 1) }, (_, i) => i + 2).map((n) => (
              <option key={n} value={n}>
                Up to {n}
              </option>
            ))}
          </select>
        </div>
      )}

      <button type="submit" disabled={pending || !question.trim()} className={button()}>
        <Plus aria-hidden="true" />
        {pending ? "Creating…" : "Create poll"}
      </button>
      {state.error && (
        <p role="alert" className="text-sm font-semibold text-bad">
          {state.error}
        </p>
      )}
    </form>
  );
}

const STATUS: Record<EventPollRow["status"], { text: string; className: string }> = {
  draft: { text: "Draft", className: "border-line bg-white/[0.04] text-fg-2" },
  open: { text: "Open", className: "border-ok/50 bg-ok/10 text-ok" },
  closed: { text: "Closed", className: "border-line bg-white/[0.04] text-fg-3" },
};

function PollCard({ eventId, poll, otherOpen, onChanged }: { eventId: string; poll: EventPollRow; otherOpen: boolean; onChanged: () => Promise<void> }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (what: "open" | "close" | "reveal") => {
    setError(null);
    start(async () => {
      const res = await pollAction(poll.id, what);
      if (res.error) setError(res.error);
      else await onChanged();
    });
  };
  const toggleLive = () => {
    setError(null);
    start(async () => {
      const res = await setPollLiveResults(poll.id, !poll.live_results);
      if (res.error) setError(res.error);
      else await onChanged();
    });
  };
  const voters = poll.results[0]?.voters ?? 0;
  const status = STATUS[poll.status];
  const revealed = !!poll.revealed_at;
  // A closed poll with votes can't be re-opened: its results are out.
  const canOpen = poll.status !== "open" && !revealed && voters === 0;
  // On only before voting starts (so every voter is told); off any time during it.
  const canSetLive = canOpen || (poll.status === "open" && !revealed && poll.live_results);

  return (
    <article className={`${card} overflow-hidden ${poll.status === "open" ? "border-maize/60" : ""}`} aria-labelledby={`poll-${poll.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-3 p-5 pb-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-xs font-semibold">
            <span className={`rounded-full border px-2.5 py-0.5 ${status.className}`}>{status.text}</span>
            <span className="text-fg-3">{kindLabel(poll.kind)}{poll.kind === "multiple" && poll.max_picks ? ` · up to ${poll.max_picks}` : ""}</span>
            {revealed && <span className="rounded-full border border-ok/50 bg-ok/10 px-2.5 py-0.5 text-ok">Answer revealed</span>}
          </p>
          <h3 id={`poll-${poll.id}`} className="mt-2 text-lg break-words text-fg">
            {poll.question}
          </h3>
        </div>
        <span className="flex flex-wrap justify-end gap-2">
          {/* Full screen: the poll and its options beside the check-in QR; results only when you choose. */}
          <Link href={`/officer/events/${eventId}/present/poll/${poll.id}`} className={button({ size: "sm" })}>
            <Presentation aria-hidden="true" />
            Present
          </Link>
          <Link href={`/officer/events/${eventId}/polls/${poll.id}`} className={button({ variant: "secondary", size: "sm" })}>
            <MonitorPlay aria-hidden="true" />
            Present results
          </Link>
          <DeletePoll poll={poll} onDeleted={onChanged} />
        </span>
      </div>

      <div className="border-t border-line/50 px-5 py-4" aria-live="polite">
        <PollResults kind={poll.kind} rows={poll.results} status={poll.status} live={poll.live_results} revealed={revealed} showCorrect />
        {canSetLive && (
          <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-3 text-sm">
            <input
              type="checkbox"
              role="switch"
              checked={poll.live_results}
              disabled={pending}
              onChange={toggleLive}
              aria-describedby={`poll-${poll.id}`}
              className="size-5 shrink-0 accent-maize"
            />
            <span>
              <span className="block font-semibold text-fg">Show results live</span>
              <span className="block text-xs text-fg-3">
                {poll.status === "open" ? "Once off, it can't be turned back on for this poll." : "Bars during voting, from 5 voters. Voters are told."}
              </span>
            </span>
          </label>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-line/50 px-5 py-3 empty:hidden">
        {canOpen && (
          <button type="button" aria-describedby={`poll-${poll.id}`} disabled={pending || otherOpen} onClick={() => run("open")} className={button({ size: "sm" })}>
            <Play aria-hidden="true" />
            {poll.status === "draft" ? "Open" : "Re-open"}
          </button>
        )}
        {poll.kind === "quiz" && poll.status !== "draft" && !revealed && (
          <button type="button" aria-describedby={`poll-${poll.id}`} disabled={pending} onClick={() => run("reveal")} className={button({ variant: poll.status === "open" ? "primary" : "secondary", size: "sm" })}>
            <Eye aria-hidden="true" />
            Reveal answer
          </button>
        )}
        {poll.status === "open" && (
          <button type="button" aria-describedby={`poll-${poll.id}`} disabled={pending} onClick={() => run("close")} className={button({ variant: "danger", size: "sm" })}>
            <Square aria-hidden="true" />
            Close
          </button>
        )}
        {canOpen && otherOpen && <span className="text-xs text-fg-3">Close the open poll to open this one.</span>}
        {poll.kind === "quiz" && poll.status === "closed" && !revealed && (
          <span className="text-xs text-fg-3">Closed: revealing now shows it on the projector only. Reveal while it&apos;s open to tell phones too.</span>
        )}
        {error && (
          <span role="alert" className="text-xs font-semibold text-bad">
            {error}
          </span>
        )}
      </div>
    </article>
  );
}

/** Delete (trash) → a confirm step. The poll, its options and votes go for good. */
function DeletePoll({ poll, onDeleted }: { poll: EventPollRow; onDeleted: () => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const voters = poll.results[0]?.voters ?? 0;

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (confirming && !d.open) d.showModal();
    if (!confirming && d.open) d.close();
  }, [confirming]);
  // Next keeps visited pages mounted but hidden: never leave a hidden modal open.
  useLayoutEffect(() => {
    const d = dialog.current;
    return () => d?.close();
  }, []);

  const cancel = () => {
    if (!pending) setConfirming(false);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setError(null);
          setConfirming(true);
        }}
        className={button({ variant: "secondary", size: "sm" })}
        aria-label={`Delete the poll: ${poll.question}`}
      >
        <Trash2 aria-hidden="true" />
        Delete
      </button>
      <dialog
        ref={dialog}
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-body`}
        onCancel={(e) => {
          e.preventDefault();
          cancel();
        }}
        className="m-auto w-[min(92vw,28rem)] rounded-2xl border border-line bg-surface p-5 text-fg shadow-lift backdrop:bg-black/70 sm:p-6"
      >
        {confirming && (
          <>
            <h3 id={`${id}-title`} className="text-lg text-fg">
              Delete this poll and its {voters === 1 ? "1 vote" : `${voters} votes`}?
            </h3>
            <p id={`${id}-body`} className="mt-1 text-sm text-fg-2">
              This can&apos;t be undone.
            </p>
            <p className="mt-3 rounded-xl border border-line/60 bg-bg-2 px-3 py-2 text-sm break-words text-fg">{poll.question}</p>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={cancel} disabled={pending} className={button({ variant: "secondary" })}>
                Cancel
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  setError(null);
                  start(async () => {
                    const res = await pollAction(poll.id, "delete");
                    if (res.error) return setError(res.error);
                    setConfirming(false);
                    await onDeleted();
                  });
                }}
                className={button({ variant: "danger" })}
              >
                <Trash2 aria-hidden="true" />
                {pending ? "Deleting…" : "Delete"}
              </button>
            </div>
            {error && (
              <p role="alert" className="mt-3 text-sm font-semibold text-bad">
                {error}
              </p>
            )}
          </>
        )}
      </dialog>
    </>
  );
}
