// Tournament teams at events. No runtime imports: the unit tests run this file
// directly with Node. The database (20261221000000_event_teams.sql) is the real
// gate for every rule here; these give friendly errors and shared wording.

export const TEAMS_MIN = 2;
export const TEAMS_MAX = 16;
/** Keep in step with event_teams_name_check. */
export const TEAM_NAME_MAX = 30;
/** A window event the check-in page fires after a check-in, so the team card looks again right away. */
export const CHECKED_IN_EVENT = "rau:checked-in";

/**
 * Default name and color for each place (team 1 first). Keep in step with
 * set_event_team_count() in the migration. Names past the 8 colors are
 * "Team 9", "Team 10"…, each still with its own color.
 */
export const TEAM_PALETTE: readonly { name: string; color: string }[] = [
  { name: "Red", color: "#ef4444" },
  { name: "Blue", color: "#3b82f6" },
  { name: "Green", color: "#22c55e" },
  { name: "Yellow", color: "#facc15" },
  { name: "Purple", color: "#a855f7" },
  { name: "Orange", color: "#f97316" },
  { name: "Pink", color: "#ec4899" },
  { name: "Teal", color: "#14b8a6" },
  { name: "Team 9", color: "#a3e635" },
  { name: "Team 10", color: "#4f46e5" },
  { name: "Team 11", color: "#b45309" },
  { name: "Team 12", color: "#22d3ee" },
  { name: "Team 13", color: "#d946ef" },
  { name: "Team 14", color: "#cbd5e1" },
  { name: "Team 15", color: "#be123c" },
  { name: "Team 16", color: "#6ee7b7" },
];

export type TeamPerson = { user_id: string; full_name: string; nickname: string | null; uniqname: string; is_officer: boolean };
export type Team = {
  id: string;
  position: number;
  name: string;
  color: string;
  url: string | null;
  /** Whose server the link opens, if an officer said. */
  host: string | null;
  /** The team's size limit (null = no limit). */
  max_size: number | null;
  members: TeamPerson[];
};
export type TeamSettings = { locked: boolean; auto_assign: boolean; include_officers: boolean };
/** What event_teams_overview() returns (officers only). */
export type TeamsOverview = {
  settings: TeamSettings;
  teams: Team[];
  unassigned: TeamPerson[];
  /** People who would be placed but can't fit in the room left (0 while any team has no limit). */
  dont_fit: number;
};

/** One row of my_event_teams(): the member's own team at an event (team fields null when not on one). */
export type MyTeam = {
  event_id: string;
  event_title: string;
  team_id: string | null;
  team_name: string | null;
  team_color: string | null;
  /** Only while the event is live, like the host. */
  url: string | null;
  host: string | null;
  /** "First L." of everyone else on the team. */
  teammates: string[] | null;
};

/** A team as a checked-in member may see it: how many people, never who. */
export type TeamToJoin = {
  id: string;
  name: string;
  color: string;
  size: number;
  max_size: number | null;
  /** Why they can't join it; null = they can. */
  blocked: "full" | "officer_spread" | null;
};
/** What event_teams_to_join() returns. */
export type TeamsToJoin = {
  /** Why they can't pick, switch or leave at all right now; null = they can. */
  blocked: "ended" | "not_started" | "officers_out" | "left" | "locked" | null;
  team_id: string | null;
  teams: TeamToJoin[];
};

export function parseTeamsToJoin(data: unknown): TeamsToJoin {
  const d = (data && typeof data === "object" ? data : {}) as Partial<TeamsToJoin>;
  return { blocked: d.blocked ?? null, team_id: d.team_id ?? null, teams: Array.isArray(d.teams) ? d.teams : [] };
}

/** What to tell a member when join_event_team() refuses (its hint says why). */
export function joinError(why: string | null | undefined): string {
  switch (why) {
    case "full":
      return "That team just filled up. Pick another one.";
    case "officer_spread":
      return "Officers are spread out: pick a team with fewer officers.";
    case "locked":
      return "Teams are locked. Ask an officer if you need to change yours.";
    case "left":
      return "You're marked as left. Tap “I'm back” on Play to join a team.";
    case "not_started":
      return "You can pick a team once the event starts.";
    case "ended":
      return "This event is over.";
    case "officers_out":
      return "Officers aren't on teams at this event.";
    case "rate_limited":
      return "Too many changes. Try again in a few minutes.";
    default:
      return "Couldn't change your team. Please try again.";
  }
}

export const EMPTY_OVERVIEW: TeamsOverview = {
  settings: { locked: false, auto_assign: false, include_officers: false },
  teams: [],
  unassigned: [],
  dont_fit: 0,
};

/** A checked value from the database (anything unexpected becomes "no teams"). */
export function parseOverview(data: unknown): TeamsOverview {
  if (!data || typeof data !== "object") return EMPTY_OVERVIEW;
  const d = data as Partial<TeamsOverview>;
  return {
    settings: { ...EMPTY_OVERVIEW.settings, ...(d.settings ?? {}) },
    teams: Array.isArray(d.teams) ? d.teams.map((t) => ({ ...t, host: t?.host ?? null, max_size: maxOrNull(t?.max_size) })) : [],
    unassigned: Array.isArray(d.unassigned) ? d.unassigned : [],
    dont_fit: typeof d.dont_fit === "number" && Number.isInteger(d.dont_fit) && d.dont_fit > 0 ? d.dont_fit : 0,
  };
}

const maxOrNull = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : null);

/** A team's limit is 1 to this. Keep in step with event_teams_max_size_check. */
export const TEAM_MAX_SIZE = 200;

/** The limit typed by an officer: empty = no limit, else a whole number 1–200. */
export function parseTeamMax(raw: string | number | null | undefined): { max: number | null } | { error: string } {
  const text = String(raw ?? "").trim();
  if (!text) return { max: null };
  if (!/^\d+$/.test(text)) return { error: `Enter a whole number from 1 to ${TEAM_MAX_SIZE}, or leave it empty for no limit.` };
  const n = Number(text);
  if (n < 1 || n > TEAM_MAX_SIZE) return { error: `A team's limit is 1 to ${TEAM_MAX_SIZE} people.` };
  return { max: n };
}

/** "12/20" with a limit, "12" without. */
export function teamSizeText(team: Pick<Team, "max_size" | "members">): string {
  return team.max_size == null ? `${team.members.length}` : `${team.members.length}/${team.max_size}`;
}

/** At or over its limit. */
export function isTeamFull(team: Pick<Team, "max_size" | "members">): boolean {
  return team.max_size != null && team.members.length >= team.max_size;
}

/** "Red is full (20/20). Move anyway?" (the database refuses the move without the override). */
export function fullTeamQuestion(team: Pick<Team, "name" | "max_size" | "members">): string {
  return `${team.name} is full (${teamSizeText(team)}). Move anyway?`;
}

/** "1 person doesn't fit" / "3 people don't fit". */
export function dontFitText(n: number): string {
  return n === 1 ? "1 person doesn’t fit" : `${n} people don’t fit`;
}

/** "Team Red" for "Red"; a name that already starts with "Team" stays as is ("Team 9"). */
export function teamLabel(name: string): string {
  const n = name.trim();
  return /^team\b/i.test(n) ? n : `Team ${n}`;
}

/** Trims and collapses spaces; error if empty or too long. */
export function normalizeTeamName(raw: string): { name: string } | { error: string } {
  const name = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (!name) return { error: "Give the team a name." };
  if (name.length > TEAM_NAME_MAX) return { error: `Keep team names to ${TEAM_NAME_MAX} characters.` };
  if (/[\u0000-\u001f\u007f]/.test(name)) return { error: "That name has characters that can't be used." };
  return { name };
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return 0;
  const [r, g, b] = m.slice(1).map((h) => {
    const c = parseInt(h, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const DARK_TEXT = "#061525";
const LIGHT_TEXT = "#ffffff";

/** Text color to put on a team-colored background: whichever of dark or white reads better. */
export function textOn(color: string): string {
  return contrastRatio(color, DARK_TEXT) >= contrastRatio(color, LIGHT_TEXT) ? DARK_TEXT : LIGHT_TEXT;
}

/** Whether an assignment counts as "shuffled" (for the projector's reveal): most people changed team. */
export function isReshuffle(before: Record<string, string>, after: Record<string, string>): boolean {
  const ids = Object.keys(after).filter((id) => id in before);
  if (ids.length < 2) return false;
  const moved = ids.filter((id) => before[id] !== after[id]).length;
  return moved / ids.length >= 0.4;
}

/** user id → team id, from an overview. */
export function assignmentOf(o: TeamsOverview): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of o.teams) for (const m of t.members) out[m.user_id] = t.id;
  return out;
}

/**
 * Projector grid: how many columns for `count` cards in a `width`×`height`
 * area, so the cards are as big as possible without getting too thin
 * (a card's usable size is its width capped at 1.6× its height).
 */
export function gridColumns(count: number, width: number, height: number, gap = 12): number {
  if (count <= 1) return 1;
  let best = 1;
  let bestScore = -1;
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const w = (width - gap * (cols - 1)) / cols;
    const h = (height - gap * (rows - 1)) / rows;
    const score = Math.min(w, h * 1.6) * Math.min(h, w);
    if (score > bestScore) {
      best = cols;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Projector card: the biggest font size (px) at which `count` names of about
 * `charsPerName` characters fit a `width`×`height` box in columns, and how
 * many columns. Line height 1.25.
 */
export function fitNames(count: number, width: number, height: number, opts: { max?: number; min?: number; charsPerName?: number } = {}) {
  const max = opts.max ?? 44;
  const min = opts.min ?? 9;
  const chars = opts.charsPerName ?? 9;
  if (count === 0 || width <= 0 || height <= 0) return { fontSize: max, columns: 1 };
  for (let size = max; size > min; size -= 1) {
    const text = size * chars * 0.62; // a bold name is ~0.6em a character
    const columns = Math.floor((width + size) / (text + size)); // a gap of 1em between columns
    if (columns < 1) continue; // even one name is wider than the box
    const rows = Math.ceil(count / columns);
    if (rows * size * 1.25 <= height) return { fontSize: size, columns };
  }
  return { fontSize: min, columns: Math.max(1, Math.floor((width + min) / (min * chars * 0.62 + min))) };
}
