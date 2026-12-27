// Live polls at events: limits, tidying, types and results math shared by the
// officer screens, the projector and the member popup. The database enforces
// every rule (supabase/migrations/20261220000000_live_polls.sql); these give
// friendly errors first. No runtime imports: the unit tests run this file with
// Node.
//
// Votes are anonymous on the site, to officers too: officers get counts only
// (public.event_poll_results()), members get no counts at all.

/** Keep in step with event_polls_question_check. */
export const POLL_QUESTION_MAX = 140;
/** Keep in step with event_poll_options_text_check. */
export const POLL_OPTION_MAX = 60;
export const POLL_OPTIONS_MIN = 2;
export const POLL_OPTIONS_MAX = 8;
/** Rating polls: 1 to 5 stars (the database makes the 5 options). */
export const RATING_STARS = 5;

/** Results show only with this many voters. Keep in step with event_poll_results(). */
export const POLL_MIN_VOTERS = 5;

export type PollKind = "single" | "multiple" | "rating" | "quiz";
export type PollStatus = "draft" | "open" | "closed";
export const POLL_STATUS_LABELS: Record<PollStatus, string> = { draft: "Draft", open: "Open", closed: "Closed" };

export const POLL_KINDS: { kind: PollKind; label: string; hint: string }[] = [
  { kind: "single", label: "Single choice", hint: "Members pick one option." },
  { kind: "multiple", label: "Multiple choice", hint: "Members pick one or more options." },
  { kind: "rating", label: "Rating", hint: "Members tap 1 to 5 stars." },
  { kind: "quiz", label: "Quiz", hint: "One correct option. Reveal it when voting is done." },
];

export const kindLabel = (kind: PollKind) => POLL_KINDS.find((k) => k.kind === kind)?.label ?? kind;

/** An open poll for the signed-in member (public.my_open_polls()). Never any counts. */
export type OpenPoll = {
  poll_id: string;
  event_id: string;
  event_title: string;
  question: string;
  kind: PollKind;
  max_picks: number | null;
  options: { id: string; text: string }[];
  voted: boolean;
  /** Quiz: the answer was revealed (correct_option_id is set only then). */
  revealed: boolean;
  correct_option_id: string | null;
  /** Results are shown while people vote (voters are told). */
  live_results: boolean;
};

/** The event_polls columns the officer screens read (no correct answer: results have it). */
export const POLL_COLUMNS = "id, question, kind, max_picks, status, created_at, revealed_at, live_results";

/** One option's result, as officers get it (public.event_poll_results()). Counts only. */
export type PollResultRow = {
  option_id: string;
  option_position: number;
  option_text: string;
  /** Null while results are held back (see resultsNote()). */
  votes: number | null;
  /** How many members voted in the poll (the same on every row). */
  voters: number;
  is_correct: boolean;
};

/** Trims and collapses spaces (the database does the same). */
export function cleanText(raw: unknown): string {
  return String(raw ?? "").trim().replace(/\s+/g, " ");
}

function lengthError(text: string, max: number, what: string): string | null {
  if (!text) return `Write ${what} first.`;
  if (text.length > max) return `Keep it to ${max} characters.`;
  if (/[\u0000-\u001f\u007f]/.test(text)) return "That has a character we can't save.";
  return null;
}

export type PollDraft = {
  question: string;
  kind: PollKind;
  options: string[];
  /** Multiple only; null = any number. */
  maxPicks: number | null;
  /** Quiz only: the correct option's index in `options` (0-based). */
  correct: number | null;
};

/**
 * Tidies a poll as typed, and says what's wrong with it, if anything (the
 * same rules as public.create_event_poll()). Rating polls ignore `options`.
 */
export function checkPoll(raw: PollDraft): { poll: PollDraft; error: string | null } {
  const question = cleanText(raw.question);
  const kind = raw.kind;
  const options = kind === "rating" ? [] : raw.options.map(cleanText);
  const poll: PollDraft = {
    question,
    kind,
    options,
    maxPicks: kind === "multiple" ? raw.maxPicks : null,
    correct: kind === "quiz" ? raw.correct : null,
  };
  const fail = (error: string) => ({ poll, error });

  const q = lengthError(question, POLL_QUESTION_MAX, "a question");
  if (q) return fail(q);
  if (!POLL_KINDS.some((k) => k.kind === kind)) return fail("Pick a poll type.");
  if (kind === "rating") return { poll, error: null };

  if (options.length < POLL_OPTIONS_MIN || options.length > POLL_OPTIONS_MAX) {
    return fail(`Polls have ${POLL_OPTIONS_MIN} to ${POLL_OPTIONS_MAX} options.`);
  }
  for (const [i, o] of options.entries()) {
    const e = lengthError(o, POLL_OPTION_MAX, `option ${i + 1}`);
    if (e) return fail(e.startsWith("Write") ? e : `Option ${i + 1}: ${e}`);
  }
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) return fail("Each option must be different.");
  if (kind === "multiple" && poll.maxPicks !== null) {
    if (!Number.isInteger(poll.maxPicks) || poll.maxPicks < 2 || poll.maxPicks > options.length) {
      return fail(`Max picks is 2 to ${options.length}, or any number.`);
    }
  }
  if (kind === "quiz" && (poll.correct === null || !Number.isInteger(poll.correct) || poll.correct < 0 || poll.correct >= options.length)) {
    return fail("Mark the correct option.");
  }
  return { poll, error: null };
}

/** How many a member may pick: 1, or max picks / every option for Multiple. */
export function maxPicksFor(poll: Pick<OpenPoll, "kind" | "max_picks" | "options">): number {
  if (poll.kind !== "multiple") return 1;
  return poll.max_picks ?? poll.options.length;
}

/** "Pick up to 3" etc., for Multiple choice. */
export function picksHint(poll: Pick<OpenPoll, "kind" | "max_picks" | "options">): string | null {
  if (poll.kind !== "multiple") return null;
  const max = maxPicksFor(poll);
  return max >= poll.options.length ? "Pick as many as you like." : `Pick up to ${max}.`;
}

/** Why there are no results yet, in words; null when they show. */
export function resultsNote(rows: PollResultRow[], poll: { status: PollStatus; live_results: boolean; revealed: boolean }): string | null {
  if (rows.every((r) => r.votes !== null)) return null;
  if (poll.status === "draft") return poll.live_results ? `Results will show live from ${POLL_MIN_VOTERS} voters.` : "Results will show when voting closes.";
  if (poll.status === "open" && !poll.revealed) {
    return poll.live_results ? `Results show once ${POLL_MIN_VOTERS} people have voted.` : "Results show when voting closes.";
  }
  return `Fewer than ${POLL_MIN_VOTERS} people voted, so results stay hidden to keep votes anonymous.`;
}

export type ResultBar = Omit<PollResultRow, "votes"> & {
  votes: number;
  /** Share of voters, 0–100, rounded. */
  percent: number;
  /** Has the most votes (ties all lead); nobody leads with no votes. */
  leader: boolean;
};

/**
 * Results in the original option order, with each option's share of VOTERS
 * (so Multiple choice can add up to more than 100%) and the leader(s).
 */
export function resultBars(rows: PollResultRow[]): { bars: ResultBar[]; voters: number } {
  const sorted = rows.map((r) => ({ ...r, votes: r.votes ?? 0 })).sort((a, b) => a.option_position - b.option_position);
  const voters = sorted[0]?.voters ?? 0;
  const top = Math.max(0, ...sorted.map((r) => r.votes));
  return {
    voters,
    bars: sorted.map((r) => ({
      ...r,
      percent: voters > 0 ? Math.round((r.votes / voters) * 100) : 0,
      leader: top > 0 && r.votes === top,
    })),
  };
}

/** A rating poll's average (1–5, one decimal), or null with no votes. */
export function ratingAverage(rows: PollResultRow[]): number | null {
  const votes = rows.reduce((n, r) => n + (r.votes ?? 0), 0);
  if (votes === 0) return null;
  const total = rows.reduce((n, r) => n + r.option_position * (r.votes ?? 0), 0);
  return Math.round((total / votes) * 10) / 10;
}

export const voterCount = (n: number) => `${n} ${n === 1 ? "voter" : "voters"}`;

/** "1 star", "4 stars". */
export const starLabel = (n: number) => `${n} ${n === 1 ? "star" : "stars"}`;
