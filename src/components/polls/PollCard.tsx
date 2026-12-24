"use client";

import { BarChart3, CircleCheck, CircleX, Star, Vote, X } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { button } from "@/components/ui/styles";
import { votePoll } from "@/app/(main)/checkin/actions";
import { maxPicksFor, picksHint, starLabel, type OpenPoll } from "@/lib/live-polls";

const PICKS_KEY = "live-poll-picks";

/**
 * This phone's own picks, so it can say "Correct!" or "Not quite" when a
 * quiz's answer is revealed. Kept only on this device: the database stores
 * who voted and what was picked separately, and never matches them up.
 */
export function rememberPicks(pollId: string, optionIds: string[]) {
  try {
    const all = { ...(JSON.parse(localStorage.getItem(PICKS_KEY) ?? "{}") as Record<string, string[]>), [pollId]: optionIds };
    // Only the last few polls.
    const recent = Object.fromEntries(Object.entries(all).slice(-20));
    localStorage.setItem(PICKS_KEY, JSON.stringify(recent));
  } catch {
    // Private mode or storage full: no Correct!/Not quite, the answer is still shown.
  }
}

function rememberedPicks(pollId: string): string[] | null {
  try {
    const picks = (JSON.parse(localStorage.getItem(PICKS_KEY) ?? "{}") as Record<string, unknown>)[pollId];
    return Array.isArray(picks) ? picks.map(String) : null;
  } catch {
    return null;
  }
}

/**
 * A live poll in the member popup: the question and options (radio buttons,
 * checkboxes up to max picks, or 1–5 stars), then Vote. After voting: "Vote
 * received", never results or counts. A revealed quiz: "Correct!" or "Not
 * quite", from this phone's remembered pick.
 */
export function PollCard({
  poll,
  sent,
  onSent,
  onGone,
  onClose,
}: {
  poll: OpenPoll;
  /** Just voted from this popup. */
  sent: boolean;
  onSent: () => void;
  onGone: () => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const id = useId();
  const max = maxPicksFor(poll);
  const hint = picksHint(poll);
  const done = sent || poll.voted;

  const toggle = (optionId: string) => {
    if (poll.kind === "multiple") {
      setPicked((p) => (p.includes(optionId) ? p.filter((x) => x !== optionId) : p.length < max ? [...p, optionId] : p));
    } else {
      setPicked([optionId]);
    }
  };

  return (
    <div className="p-5 sm:p-6">
      <div className="flex items-start justify-between gap-3">
        <p className="flex items-center gap-2 text-xs font-semibold tracking-[0.15em] text-maize uppercase">
          <BarChart3 aria-hidden="true" className="size-4" />
          {poll.kind === "quiz" ? "Live quiz" : "Live poll"} · {poll.event_title}
        </p>
        <button type="button" onClick={onClose} className={button({ variant: "ghost", size: "sm", className: "-mt-2 -mr-2 px-2" })} aria-label={done ? "Close" : "Not now"}>
          <X aria-hidden="true" />
        </button>
      </div>
      <h2 id="live-poll-title" className="mt-2 text-2xl leading-snug break-words text-fg">
        {poll.question}
      </h2>

      {poll.revealed && poll.correct_option_id ? (
        <Revealed poll={poll} onClose={onClose} />
      ) : done ? (
        <div className="mt-5 space-y-4 text-center" role="status">
          <p className="flex items-center justify-center gap-2 font-display text-2xl font-extrabold text-ok">
            <CircleCheck aria-hidden="true" className="size-7" />
            Vote received
          </p>
          {poll.kind === "quiz" && <p className="text-sm text-fg-2">Watch the screen for the answer.</p>}
          {poll.live_results && <p className="text-sm text-fg-2">Results are shown live once 5 people have voted.</p>}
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
              const res = await votePoll(poll.poll_id, picked);
              if (res.ok) rememberPicks(poll.poll_id, picked);
              if (res.ok || res.already) return onSent();
              setError(res.error ?? "Couldn't send your vote. Please try again.");
              if (res.closed) onGone();
            });
          }}
        >
          <fieldset aria-describedby={`${id}-note`}>
            <legend className="sr-only">{poll.kind === "rating" ? "Your rating" : "Your choice"}</legend>
            {poll.kind === "rating" ? (
              <Stars poll={poll} picked={picked} onPick={toggle} />
            ) : (
              <div className="space-y-2">
                {hint && <p className="text-sm font-semibold text-fg-2">{hint}</p>}
                {poll.options.map((o) => {
                  const checked = picked.includes(o.id);
                  const full = poll.kind === "multiple" && !checked && picked.length >= max;
                  return (
                    <label
                      key={o.id}
                      className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-[10px] border px-4 py-2.5 text-base break-words transition-colors ${
                        checked ? "border-maize bg-maize/[0.08] text-fg" : "border-line bg-bg-2 text-fg"
                      } ${full ? "cursor-not-allowed opacity-60" : ""}`}
                    >
                      <input
                        type={poll.kind === "multiple" ? "checkbox" : "radio"}
                        name={`${id}-pick`}
                        value={o.id}
                        checked={checked}
                        disabled={full}
                        onChange={() => toggle(o.id)}
                        className="size-5 shrink-0 accent-maize"
                      />
                      <span className="min-w-0">{o.text}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </fieldset>
          <p id={`${id}-note`} className="text-xs text-fg-3">
            Anonymous. One vote each.{poll.live_results && " Results are shown live once 5 people have voted."}
          </p>
          <button type="submit" disabled={pending || picked.length === 0} className={button({ size: "lg", full: true })}>
            <Vote aria-hidden="true" />
            {pending ? "Sending…" : "Vote"}
          </button>
          {error && (
            <p role="alert" className="text-sm font-semibold text-bad">
              {error}
            </p>
          )}
        </form>
      )}
    </div>
  );
}

/** 1–5 stars: radio buttons drawn as stars (picking 4 fills four). */
function Stars({ poll, picked, onPick }: { poll: OpenPoll; picked: string[]; onPick: (id: string) => void }) {
  const id = useId();
  const chosen = poll.options.findIndex((o) => picked.includes(o.id)) + 1; // 0 = none
  return (
    <div className="flex justify-center gap-1 sm:gap-2" data-testid="rating-stars">
      {poll.options.map((o, i) => {
        const n = i + 1;
        return (
          <label key={o.id} className="relative cursor-pointer rounded-xl p-1.5 has-focus-visible:outline-3 has-focus-visible:outline-maize">
            <input type="radio" name={`${id}-stars`} value={o.id} checked={chosen === n} onChange={() => onPick(o.id)} className="sr-only" />
            <span className="sr-only">{starLabel(n)}</span>
            <Star aria-hidden="true" className={`size-11 transition-colors sm:size-12 ${n <= chosen ? "fill-maize text-maize" : "text-fg-3"}`} />
          </label>
        );
      })}
    </div>
  );
}

/** A revealed quiz: Correct! / Not quite (from this phone's pick), and the answer. */
function Revealed({ poll, onClose }: { poll: OpenPoll; onClose: () => void }) {
  // Read once, on the reveal (browser only: this renders after the popup opens).
  const [mine] = useState(() => (typeof window === "undefined" ? null : rememberedPicks(poll.poll_id)));
  const answer = poll.options.find((o) => o.id === poll.correct_option_id)?.text;
  const right = mine ? mine.includes(poll.correct_option_id!) : null;
  return (
    <div className="mt-5 space-y-4 text-center" role="status">
      {right === true && (
        <p className="flex items-center justify-center gap-2 font-display text-3xl font-extrabold text-ok">
          <CircleCheck aria-hidden="true" className="size-8" />
          Correct!
        </p>
      )}
      {right === false && (
        <p className="flex items-center justify-center gap-2 font-display text-3xl font-extrabold text-maize">
          <CircleX aria-hidden="true" className="size-8" />
          Not quite
        </p>
      )}
      <p className="text-base text-fg-2">
        The answer: <span className="font-bold break-words text-fg">{answer}</span>
      </p>
      <button type="button" onClick={onClose} className={button({ variant: "secondary", full: true })}>
        Done
      </button>
    </div>
  );
}
