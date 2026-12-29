// The projector: what one shows, and what officers' screens say about it.
// The database cuts everything to what the room may see (private.projector_payload
// in supabase/migrations/20270104000000_projector.sql); this only gives it types.
// No runtime imports: the unit tests run this file directly with Node.
import type { PollKind, PollResultRow, PollStatus } from "./live-polls";

export type ProjectorView = "idle" | "poll" | "question" | "raffle" | "teams" | "roll_call";
export const PROJECTOR_VIEWS: ProjectorView[] = ["idle", "poll", "question", "raffle", "teams", "roll_call"];
export const isProjectorView = (v: unknown): v is ProjectorView => PROJECTOR_VIEWS.includes(v as ProjectorView);

export type RaffleSpin = { draw_id: string; names: string[]; index: number; epic: boolean; age_ms: number };

type ViewData =
  | { view: "idle"; data: null }
  | {
      view: "poll";
      data: {
        id: string;
        question: string;
        kind: PollKind;
        status: PollStatus;
        live_results: boolean;
        revealed: boolean;
        options: { position: number; text: string }[];
        /** Null: results are off. */
        results: { position: number; text: string; votes: number | null; voters: number; is_correct: boolean }[] | null;
      };
    }
  | { view: "question"; data: { id: string; text: string; is_open: boolean; word_cloud: boolean; answers: { id: string; text: string }[] | null } }
  | { view: "raffle"; data: { id: string; name: string; names: string[]; spin: RaffleSpin | null } }
  | { view: "teams"; data: { position: number; name: string; color: string; max_size: number | null; members: string[] }[] }
  | { view: "roll_call"; data: { running: boolean; ends_in: number; answered: number } };

/** The countdown (private.projector_timer): `left_ms` by the database's clock, below zero once it's over. */
export type ProjectorTimer = { running: boolean; left_ms: number; big: boolean; muted: boolean };

/** Everything a projector shows, already safe for the room. */
export type ProjectorPayload = ViewData & {
  /** Null: no timer. `big`: it fills the screen; if not, it's in the corner. */
  timer: ProjectorTimer | null;
  title: string;
  state: "active" | "cancelled" | "archived";
  started: boolean;
  over: boolean;
  checkin_open: boolean;
  code: string | null;
  capacity: number | null;
  /** Null: hidden. */
  count: number | null;
};

/** A payload from the network, or null if it isn't one (the screen then keeps what it has). */
export function parseProjectorPayload(raw: unknown): ProjectorPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Partial<ProjectorPayload>;
  if (!isProjectorView(p.view) || typeof p.title !== "string") return null;
  if (p.view !== "idle" && (p.data === null || typeof p.data !== "object")) return null;
  return { ...p, timer: parseTimer(p.timer) } as ProjectorPayload;
}

function parseTimer(raw: unknown): ProjectorTimer | null {
  const t = raw as Partial<ProjectorTimer> | null | undefined;
  return t && typeof t === "object" && Number.isFinite(t.left_ms) ? { running: !!t.running, left_ms: t.left_ms!, big: !!t.big, muted: !!t.muted } : null;
}

/** The rows PollResults takes. */
export const projectorPollRows = (rows: { position: number; text: string; votes: number | null; voters: number; is_correct: boolean }[]): PollResultRow[] =>
  rows.map((r) => ({ option_id: String(r.position), option_position: r.position, option_text: r.text, votes: r.votes, voters: r.voters, is_correct: r.is_correct }));

/** What a paired screen hears back. */
export type ScreenReply =
  | { status: "waiting"; code: string; ends_in: number; channel: string }
  | { status: "paired"; payload: ProjectorPayload; channel: string }
  | { status: "ended" };

export type ProjectorStatus = {
  projector: {
    view: ProjectorView;
    item_id: string | null;
    show_results: boolean;
    word_cloud: boolean;
    hide_count: boolean;
    epic: boolean;
    set_by: string | null;
    set_by_name: string | null;
    draw_id: string | null;
    draw_name: string | null;
    spin_epic: boolean | null;
    spin_age_ms: number | null;
    window_open: boolean;
    timer: ProjectorTimer | null;
  } | null;
  screens: { id: string; paired_at: string; on: boolean; paired_by_name: string | null }[];
};

export function parseProjectorStatus(raw: unknown): ProjectorStatus {
  const s = (raw ?? {}) as Partial<ProjectorStatus>;
  if (typeof raw !== "object" || !Array.isArray(s.screens)) throw new Error("projector status: unexpected reply");
  return { projector: s.projector ? { ...s.projector, timer: parseTimer(s.projector.timer) } : null, screens: s.screens };
}

/** Is anything showing it: a signed-in window, or a paired screen that's on. */
export const projectorIsOn = (s: ProjectorStatus) => !!s.projector?.window_open || s.screens.some((x) => x.on);

export const VIEW_NAMES: Record<ProjectorView, string> = {
  idle: "Check-in QR",
  poll: "Poll",
  question: "Question",
  raffle: "Raffle",
  teams: "Teams",
  roll_call: "Roll call",
};

/** What the remote lists: what's open now first, then wheels, drafts, and what's closed. */
export type RemoteItem =
  | { view: "poll" | "question"; id: string; text: string; status: PollStatus }
  | { view: "raffle"; id: string; text: string; entrants: number };

export function remoteItems(
  polls: { id: string; question: string; status: PollStatus }[],
  questions: { id: string; text: string; is_open: boolean }[],
  wheels: { id: string; name: string; entrants: number }[],
): RemoteItem[] {
  const items: RemoteItem[] = [
    ...polls.map((p) => ({ view: "poll" as const, id: p.id, text: p.question, status: p.status })),
    ...questions.map((q) => ({ view: "question" as const, id: q.id, text: q.text, status: q.is_open ? ("open" as const) : ("closed" as const) })),
    ...wheels.map((w) => ({ view: "raffle" as const, id: w.id, text: w.name, entrants: w.entrants })),
  ];
  const rank = (i: RemoteItem) => (i.view === "raffle" ? 1 : { open: 0, draft: 2, closed: 3 }[i.status]);
  return items.sort((a, b) => rank(a) - rank(b));
}

/**
 * How long after a spin the officers' screens name the winner: once the wheel
 * has surely stopped on the projector (it may start a few seconds late, when
 * live updates are down).
 */
export const winnerAfterMs = (epic: boolean) => (epic ? 15_500 : 9_500);

/** A spin older than this is over: a projector that opens now shows the winner straight away. */
export const spinIsOver = (spin: Pick<RaffleSpin, "age_ms" | "epic">) => spin.age_ms > (spin.epic ? 12_000 : 6_500);

export const cleanPairingCode = (raw: unknown) => String(raw ?? "").replace(/[^A-Za-z]/g, "").toUpperCase();

export const TIMER_ACTIONS = ["start", "pause", "resume", "add", "stop", "big", "corner", "mute", "unmute"] as const;
export type TimerAction = (typeof TIMER_ACTIONS)[number];
/** The same limits as control_projector_timer(), in seconds. */
export const TIMER_MIN = 5;
export const TIMER_MAX = 3 * 60 * 60;
/** After zero it stays up this long, unless an officer stops it. */
export const TIMER_LINGER_MS = 60_000;

/** "4:59", or "1:02:03" from an hour up. The last second shows 0:01, and 0:00 is over. */
export function timerText(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s % 60).padStart(2, "0")}`;
}

/** Minutes and seconds as typed, in seconds, or null if that isn't a time a timer can have. */
export function timerSeconds(minutes: string, seconds: string): number | null {
  const whole = (v: string) => (v.trim() === "" ? 0 : /^\d{1,4}$/.test(v.trim()) ? Number(v) : NaN);
  const total = whole(minutes) * 60 + whole(seconds);
  return total >= TIMER_MIN && total <= TIMER_MAX ? total : null;
}

/**
 * When a running timer ends, on this page's own clock. Each reply took a while
 * to arrive, so it says a bit too late: of replies about the same end, the
 * earliest is the closest. A bigger change is a real one (a minute more).
 */
export function timerEnd(before: number | null, leftMs: number, now: number): number {
  const end = now + leftMs;
  return before !== null && Math.abs(end - before) < 1500 ? Math.min(before, end) : end;
}

/** The bell is still to come: not muted, and not over. */
export const timerWillRing = (timer: ProjectorTimer | null): boolean => !!timer && !timer.muted && timer.left_ms > 0;
