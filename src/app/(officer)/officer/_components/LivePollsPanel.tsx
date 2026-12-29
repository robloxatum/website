"use client";

import { BarChart3, ChevronDown, Eye, Play, Plus, Square, Trash2, TriangleAlert, X } from "lucide-react";
import { useActionState, useId, useRef, useState, useTransition } from "react";
import { PollResults } from "@/components/polls/PollResults";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { button, card, field, label, switchInput } from "@/components/ui/styles";
import { attempt, CHECK_FIRST } from "@/lib/attempt";
import {
  kindLabel,
  POLL_MIN_VOTERS,
  POLL_KINDS,
  POLL_OPTION_MAX,
  POLL_OPTIONS_MAX,
  POLL_OPTIONS_MIN,
  POLL_QUESTION_MAX,
  POLL_STATUS_LABELS,
  type PollKind,
} from "@/lib/live-polls";
import { usePanel } from "@/lib/read-panel";
import { useEarlyTyping } from "@/lib/use-hydrated";
import { useLiveTopics } from "@/lib/use-live-topics";
import { createPoll, pollAction, setPollLiveResults, type PollFormState } from "../actions";
import { useLiveCount } from "./EventConsole";
import { OpenOnDevice, PollOnProjector } from "./Projector";
import { SectionIntro } from "./SectionIntro";
import type { EventPollRow } from "../data";

/**
 * Live polls on the officer event page: create one (a draft), Open it (one
 * open poll per event), see how many voted, Reveal a quiz's answer, Close (then
 * the results show, from 5 voters; or while voting with Show results live),
 * Delete. On the projector, results stay hidden until you show them there; a
 * closed poll opens on them.
 *
 * Results are counts only: nothing here has (or could get) who voted, or who
 * picked what. Everything is rendered as plain text.
 */
export function LivePollsPanel({ eventId, initial }: { eventId: string; initial: EventPollRow[] }) {
  const [polls, setPolls] = useState(initial);

  const reload = usePanel("polls", eventId, setPolls);

  // Officers only: a vote, or any poll change (empty messages; then a re-read).
  useLiveTopics([`poll-results:${eventId}`], () => void reload());

  const open = polls.find((p) => p.status === "open") ?? null;

  return (
    <section aria-labelledby="polls-title">
      <h2 id="polls-title" className="mb-1 flex items-center gap-2.5 text-xl text-fg">
        <BarChart3 aria-hidden="true" className="size-6 text-maize" />
        Live polls
      </h2>
      <SectionIntro about="live polls" summary="Members vote in a popup, anonymously.">
        Create a poll, then Open it: members checked in to this event get a popup to vote (once each). Votes are anonymous,
        even to officers. Results show when voting closes, if at least 5 people voted; turn on Show results live first to see
        them during voting (voters are told). On the projector they stay hidden until you tap Show results; a closed poll
        opens on them.
      </SectionIntro>

      {/* The open poll, then the form (folded away once there are polls), then the rest. */}
      <div className="space-y-4">
        {open && <PollCard key={open.id} eventId={eventId} poll={open} otherOpen={false} onChanged={reload} />}
        <NewPoll eventId={eventId} startOpen={initial.length === 0} onCreated={reload} />
        {polls
          .filter((p) => p !== open)
          .map((p) => (
            <PollCard key={p.id} eventId={eventId} poll={p} otherOpen={!!open} onChanged={reload} />
          ))}
      </div>
    </section>
  );
}

/** "New poll": opens the form. Folded again after each poll made, with focus back here; what's typed stays while it's folded. */
function NewPoll({ eventId, startOpen, onCreated }: { eventId: string; startOpen: boolean; onCreated: () => Promise<void> }) {
  const [open, setOpen] = useState(startOpen);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  return (
    <div className={card}>
      <button
        ref={toggle}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-14 w-full items-center gap-2.5 rounded-2xl px-5 text-left font-semibold text-fg hover:text-maize"
      >
        <Plus aria-hidden="true" className="size-5 text-maize" />
        New poll
        <ChevronDown aria-hidden="true" className={`ml-auto size-5 text-fg-3 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      <div id={id} hidden={!open} className="px-5 pb-5">
        <CreatePollForm
          eventId={eventId}
          onCreated={async () => {
            await onCreated();
            setOpen(false);
            toggle.current?.focus();
          }}
        />
      </div>
    </div>
  );
}

function CreatePollForm({ eventId, onCreated }: { eventId: string; onCreated: () => Promise<void> }) {
  const [state, action, pending] = useActionState<PollFormState, FormData>(async (prev, formData) => {
    const res = await attempt(() => createPoll(eventId, prev, formData), CHECK_FIRST);
    if (res.created) await onCreated();
    // Keep the form (its key, and so what's typed) unless a poll was created.
    return { ...prev, error: undefined, ...res };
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
  const form = useRef<HTMLFormElement>(null);
  useEarlyTyping(form);

  const setOption = (i: number, v: string) => setOptions((o) => o.map((x, j) => (j === i ? v : x)));
  const removeOption = (i: number) => {
    setOptions((o) => o.filter((_, j) => j !== i));
    setCorrect((c) => (c === null ? null : c === i ? null : c > i ? c - 1 : c));
    setMaxPicks((m) => (m && Number(m) > options.length - 1 ? "" : m));
  };

  return (
    <form ref={form} action={action} className="space-y-4" aria-label="Create poll">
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
          placeholder="Which game is next?"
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
  draft: { text: POLL_STATUS_LABELS.draft, className: "border-line bg-white/[0.04] text-fg-2" },
  open: { text: POLL_STATUS_LABELS.open, className: "border-ok/50 bg-ok/10 text-ok" },
  closed: { text: POLL_STATUS_LABELS.closed, className: "border-line bg-white/[0.04] text-fg-3" },
};

/** A closed poll with votes can't be re-opened: its results are out. */
const canOpenPoll = (poll: EventPollRow) => poll.status !== "open" && !poll.revealed_at && !(poll.results[0]?.voters ?? 0);

/** Open, Reveal answer and Close, with what they ask first. On its card and on the remote. */
export function PollActions({ poll, otherOpen, onChanged }: { poll: EventPollRow; otherOpen: boolean; onChanged: () => Promise<void> }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // Which question is up: "open" (results live?) or "close" (there are votes).
  const [asking, setAsking] = useState<"open" | "close" | null>(null);
  const act = (action: () => Promise<{ error?: string }>) => {
    setError(null);
    start(async () => {
      const res = await attempt(action);
      if (res.error) return setError(res.error);
      setAsking(null);
      await onChanged();
    });
  };
  const run = (what: "close" | "reveal") => act(() => pollAction(poll.id, what));
  const openWith = (live: boolean) =>
    act(async () => {
      const set = live === poll.live_results ? {} : await setPollLiveResults(poll.id, live);
      return set.error ? set : pollAction(poll.id, "open");
    });
  const ask = (what: "open" | "close") => {
    setError(null);
    setAsking(what);
  };
  const cancel = () => {
    if (pending) return;
    setError(null);
    setAsking(null);
  };
  const voters = poll.results[0]?.voters ?? 0;
  const revealed = !!poll.revealed_at;
  const canOpen = canOpenPoll(poll);

  return (
    <div className="flex flex-wrap items-center gap-2 empty:hidden">
      {canOpen && (
        <button type="button" aria-describedby={`poll-${poll.id}`} disabled={pending || otherOpen} onClick={() => ask("open")} className={button({ variant: poll.status === "draft" ? "primary" : "secondary", size: "sm" })}>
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
        <button type="button" aria-describedby={`poll-${poll.id}`} disabled={pending} onClick={() => (voters > 0 ? ask("close") : run("close"))} className={button({ variant: "danger", size: "sm" })}>
          <Square aria-hidden="true" />
          Close
        </button>
      )}
      {canOpen && otherOpen && <span className="text-xs text-fg-3">Close the open poll to open this one.</span>}
      {poll.kind === "quiz" && poll.status === "closed" && !revealed && (
        <span className="text-xs text-fg-3">Reveal the answer to tell voters&apos; phones Correct! or Not quite.</span>
      )}
      {error && !asking && (
        <span role="alert" className="text-xs font-semibold text-bad">
          {error}
        </span>
      )}
      <OpenPollDialog poll={poll} open={asking === "open"} pending={pending} error={error} onCancel={cancel} onOpen={openWith} />
      <ClosePollDialog poll={poll} voters={voters} open={asking === "close"} pending={pending} error={error} onCancel={cancel} onClose={() => run("close")} />
    </div>
  );
}

function PollCard({ eventId, poll, otherOpen, onChanged }: { eventId: string; poll: EventPollRow; otherOpen: boolean; onChanged: () => Promise<void> }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const toggleLive = () => {
    setError(null);
    start(async () => {
      const res = await attempt(() => setPollLiveResults(poll.id, !poll.live_results));
      if (res.error) setError(res.error);
      else await onChanged();
    });
  };
  const status = STATUS[poll.status];
  const revealed = !!poll.revealed_at;
  // On only before voting starts (so every voter is told); off any time during it.
  const canSetLive = canOpenPoll(poll) || (poll.status === "open" && !revealed && poll.live_results);
  const closed = poll.status === "closed";

  return (
    <article className={`${card} overflow-hidden ${poll.status === "open" ? "border-maize/60" : ""}`} aria-labelledby={`poll-${poll.id}`}>
      <div className="p-5 pb-3">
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
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 px-5 pb-3">
        <PollOnProjector pollId={poll.id} question={poll.question} closed={closed} held={!closed && !poll.live_results && !revealed} primary={poll.status === "open"} />
        {/* Until it's closed: the poll beside the check-in QR, results only when you choose. Closed: its results. */}
        <OpenOnDevice href={closed ? `/officer/events/${eventId}/polls/${poll.id}` : `/officer/events/${eventId}/present/poll/${poll.id}`} name={poll.question} />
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
              className={switchInput}
            />
            <span>
              <span className="block font-semibold text-fg">Show results live</span>
              <span className="block text-xs text-fg-3">
                {poll.status === "open" ? "Once off, it can't be turned back on for this poll." : "Bars during voting, from 5 voters. Voters are told."}
              </span>
            </span>
          </label>
        )}
        {error && (
          <p role="alert" className="mt-2 text-sm font-semibold text-bad">
            {error}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-line/50 px-5 py-3">
        <PollActions poll={poll} otherOpen={otherOpen} onChanged={onChanged} />
        {/* Away from the rest, so it isn't tapped by mistake. */}
        <span className="ml-auto">
          <DeletePoll poll={poll} onDeleted={onChanged} />
        </span>
      </div>
    </article>
  );
}

/** Before opening: results live or after voting, and a warning if too few people are here to see any. */
function OpenPollDialog({ poll, open, pending, error, onCancel, onOpen }: { poll: EventPollRow; open: boolean; pending: boolean; error: string | null; onCancel: () => void; onOpen: (live: boolean) => void }) {
  const here = useLiveCount();
  return (
    <ConfirmDialog
      open={open}
      title="Show results live?"
      onCancel={onCancel}
      error={error}
      actions={
        <div className="grid w-full grid-cols-2 gap-2">
          <button type="button" disabled={pending} onClick={() => onOpen(false)} className={button({ variant: poll.live_results ? "secondary" : "primary" })}>
            After voting
          </button>
          <button type="button" disabled={pending} onClick={() => onOpen(true)} className={button({ variant: poll.live_results ? "primary" : "secondary" })}>
            Show live
          </button>
          <button type="button" onClick={onCancel} disabled={pending} className={button({ variant: "ghost", className: "col-span-2" })}>
            Cancel
          </button>
        </div>
      }
    >
      <p>
        Live: bars move while people vote, and voters are told. After voting: results show once you close the poll. You can&apos;t
        turn live on later.
      </p>
      <p className="rounded-xl border border-line/60 bg-bg-2 px-3 py-2 break-words text-fg">{poll.question}</p>
      {here < POLL_MIN_VOTERS && (
        <p className="flex items-start gap-2 rounded-xl border border-maize/50 bg-maize/10 px-3 py-2 text-fg">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-maize" />
          <span>
            {here === 0 ? "Nobody is" : here === 1 ? "Only 1 person is" : `Only ${here} people are`} checked in. Results stay hidden until {POLL_MIN_VOTERS} people
            vote, so votes stay anonymous.
          </span>
        </p>
      )}
    </ConfirmDialog>
  );
}

/** Closing with votes in: it can't be opened again, so ask. */
function ClosePollDialog({ poll, voters, open, pending, error, onCancel, onClose }: { poll: EventPollRow; voters: number; open: boolean; pending: boolean; error: string | null; onCancel: () => void; onClose: () => void }) {
  return (
    <ConfirmDialog
      open={open}
      title={`Close this poll with ${voters === 1 ? "1 vote" : `${voters} votes`}?`}
      onCancel={onCancel}
      error={error}
      actions={
        <>
          <button type="button" onClick={onCancel} disabled={pending} className={button({ variant: "secondary" })}>
            Keep it open
          </button>
          <button type="button" disabled={pending} onClick={onClose} className={button({ variant: "danger" })}>
            <Square aria-hidden="true" />
            {pending ? "Closing…" : "Close poll"}
          </button>
        </>
      }
    >
      <p>
        Voting stops, and it can&apos;t be opened again.
        {voters < POLL_MIN_VOTERS && ` Its results stay hidden: that takes ${POLL_MIN_VOTERS} voters.`}
      </p>
      <p className="rounded-xl border border-line/60 bg-bg-2 px-3 py-2 break-words text-fg">{poll.question}</p>
    </ConfirmDialog>
  );
}

/** Delete (trash) → a confirm step. The poll, its options and votes go for good. */
function DeletePoll({ poll, onDeleted }: { poll: EventPollRow; onDeleted: () => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const voters = poll.results[0]?.voters ?? 0;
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
        className={button({ variant: "ghost", size: "sm" })}
        aria-label={`Delete the poll: ${poll.question}`}
      >
        <Trash2 aria-hidden="true" />
        Delete
      </button>
      <ConfirmDialog
        open={confirming}
        title={<>Delete this poll and its {voters === 1 ? "1 vote" : `${voters} votes`}?</>}
        onCancel={cancel}
        error={error}
        actions={
          <>
            <button type="button" onClick={cancel} disabled={pending} className={button({ variant: "secondary" })}>
              Cancel
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setError(null);
                start(async () => {
                  const res = await attempt(() => pollAction(poll.id, "delete"));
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
          </>
        }
      >
        <p>This can&apos;t be undone.</p>
        <p className="rounded-xl border border-line/60 bg-bg-2 px-3 py-2 break-words text-fg">{poll.question}</p>
      </ConfirmDialog>
    </>
  );
}
