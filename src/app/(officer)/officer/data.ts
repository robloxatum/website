import "server-only";
import type { AuditAction, EventChange } from "@/lib/activity";
import { sortServers, type GameServer } from "@/lib/game-links";
import { PANEL_READS, type Panel, type PanelData } from "@/lib/panel-reads";
import { parsePresence } from "@/lib/presence";
import { parseOverview } from "@/lib/teams";
import type { Role } from "@/lib/roles";
import { createClient } from "@/lib/supabase/server";
import type { OfficerEvent } from "@/lib/types";

export const OFFICER_EVENT_COLUMNS =
  "id, title, description, location, starts_at, ends_at, category, capacity, state, flyer_path, flyer_width, flyer_height, cover_path, cover_width, cover_height, recap_url, checkin_open, checkin_reopened, checkin_reopened_until, checkin_is_open";

export type OfficerEventWithCount = OfficerEvent & { attendance: { count: number }[]; event_rsvps: { count: number }[] };

export async function getOfficerEvents() {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("events")
    .select(`${OFFICER_EVENT_COLUMNS}, attendance(count), event_rsvps(count)`)
    .order("starts_at", { ascending: false })
    .returns<OfficerEventWithCount[]>();
  if (error) console.error("Failed to load officer events", error.message);
  return data ?? [];
}

export async function getOfficerEvent(id: string) {
  const supabase = await createClient();
  const [{ data: event }, { data: code }] = await Promise.all([
    supabase.from("events").select(OFFICER_EVENT_COLUMNS).eq("id", id).maybeSingle<OfficerEvent>(),
    supabase.from("event_codes").select("code").eq("event_id", id).maybeSingle<{ code: string }>(),
  ]);
  return event ? { event, code: code?.code ?? null } : null;
}

export type AttendeeRow = {
  user_id: string;
  /** For a manual entry (is_manual), when it was added. */
  checked_in_at: string;
  /** Marked as attended by the owner rather than checked in. */
  is_manual: boolean;
  profiles: { full_name: string; nickname: string | null; uniqname: string; roblox_username: string | null; roblox_user_id: number | null } | null;
};

export async function getAttendees(eventId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("attendance")
    .select("user_id, checked_in_at, is_manual, profiles(full_name, nickname, uniqname, roblox_username, roblox_user_id)")
    .eq("event_id", eventId)
    .order("checked_in_at", { ascending: true })
    .returns<AttendeeRow[]>();
  if (error) console.error("Failed to load attendance", error.message);
  return data ?? [];
}

export type AuditRow = {
  id: number;
  at: string;
  action: AuditAction;
  actor: string | null;
  member: string | null;
  uniqname: string | null;
  reason: string | null;
  wheel: string | null;
  event_id: string | null;
  event_title: string | null;
  /** Everyone an action was about, when it was more than one ("Name (uniqname)"). */
  members: string[] | null;
  /** The role before and after, when one was changed. */
  role_from: Role | null;
  role_to: Role | null;
  /** What an edit changed. */
  changes: EventChange[] | null;
  /** The announcement's text. */
  message: string | null;
};

export const AUDIT_PAGE = 100;

/** The log, newest first: everything, or one event's, one person's (who did it) or some `actions`. Owner only (owner_audit_log() refuses anyone else). */
export async function getAuditLog({ eventId = null, actorId = null, before = null, actions = null }: { eventId?: string | null; actorId?: string | null; before?: number | null; actions?: AuditAction[] | null } = {}): Promise<AuditRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("owner_audit_log", { p_event_id: eventId, p_before: before, p_limit: AUDIT_PAGE, p_actions: actions, p_actor: actorId });
  if (error) console.error("Failed to load the activity log", error.message);
  return (data ?? []) as AuditRow[];
}

export type AuditFilters = { people: { id: string; name: string }[]; events: { id: string; title: string; starts_at: string | null }[] };

/** Everyone and every event on the log, to filter by. Owner only. */
export async function getAuditFilters(): Promise<AuditFilters> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("owner_audit_filters");
  if (error) console.error("Failed to load the activity log's filters", error.message);
  return (data as AuditFilters | null) ?? { people: [], events: [] };
}

/** Records an export before it's sent. False: it wasn't recorded, so don't send it. */
export async function logExport(kind: "members" | "attendance" | "backup", eventId: string | null = null): Promise<boolean> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("log_export", { p_kind: kind, p_event_id: eventId });
  if (error) console.error("Couldn't record an export", error.message);
  return !error;
}

export const exportNotLogged = () => new Response("Couldn't make the export. Please try again.", { status: 500, headers: { "Cache-Control": "no-store" } });

/** Totals for the dashboard summary cards (officer RLS: officers can count all rows). */
export async function getOfficerTotals() {
  const supabase = await createClient();
  const [{ count: members }, { count: checkins }] = await Promise.all([
    supabase.from("profiles").select("*", { count: "exact", head: true }),
    supabase.from("attendance").select("*", { count: "exact", head: true }),
  ]);
  return { members: members ?? 0, checkins: checkins ?? 0 };
}

/** The event's live game servers, in order (officers can always read them; RLS). */
export async function getGameServers(eventId: string): Promise<GameServer[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("event_game_servers")
    .select("id, url, label, is_full, position, host, created_at")
    .eq("event_id", eventId)
    .returns<(GameServer & { created_at: string })[]>();
  if (error) console.error("Failed to load game servers", error.message);
  return sortServers(data ?? []).map(({ id, url, label, is_full, position, host }) => ({ id, url, label, is_full, position, host }));
}

/** The current announcement, even past its hide-after time (officer RLS). */
export async function getAnnouncementForOfficer() {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("announcements")
    .select("id, message, link, style, hide_after, created_at")
    .maybeSingle<import("@/lib/announcement").Announcement & { created_at: string }>();
  if (error) console.error("Failed to load announcement", error.message);
  return data ?? null;
}

export type RsvpRow = {
  user_id: string;
  created_at: string;
  profiles: { full_name: string; nickname: string | null; uniqname: string; roblox_username: string | null; roblox_user_id: number | null } | null;
};

/** Who said "I'm going" (officers only; RLS). Never shown publicly. */
export async function getRsvps(eventId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("event_rsvps")
    .select("user_id, created_at, profiles(full_name, nickname, uniqname, roblox_username, roblox_user_id)")
    .eq("event_id", eventId)
    .order("created_at", { ascending: true })
    .returns<RsvpRow[]>();
  if (error) console.error("Failed to load RSVPs", error.message);
  return data ?? [];
}

type DrawProfile = { full_name: string; nickname: string | null; uniqname: string } | null;

export type RaffleDrawRow = {
  id: string;
  status: "won" | "skipped";
  drawn_at: string;
  /** Null: saved, but no screen has shown the winner yet. */
  shown_at: string | null;
  winner: DrawProfile;
  drawer: DrawProfile;
};

export type RaffleWheelRow = {
  id: string;
  name: string;
  created_at: string;
  raffle_draws: RaffleDrawRow[];
  include_committee: boolean;
  include_directors: boolean;
  include_officers: boolean;
  /** How many are on the wheel now (eligible, not yet won it). */
  entrants: number;
};

/** The event's raffle wheels, oldest first, each with its draws (newest first). Officers only (RLS). */
export async function getRaffleWheels(eventId: string): Promise<RaffleWheelRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("raffle_wheels")
    .select(
      "id, name, created_at, include_committee, include_directors, include_officers, raffle_draws(id, status, drawn_at, shown_at, " +
        "winner:profiles!raffle_draws_winner_user_id_fkey(full_name, nickname, uniqname), " +
        "drawer:profiles!raffle_draws_drawn_by_fkey(full_name, nickname, uniqname))",
    )
    .eq("event_id", eventId)
    .order("created_at", { ascending: true })
    .order("drawn_at", { referencedTable: "raffle_draws", ascending: false })
    .returns<Omit<RaffleWheelRow, "entrants">[]>();
  if (error) console.error("Failed to load raffle wheels", error.message);
  const wheels = data ?? [];
  const counts = await Promise.all(
    wheels.map(async (w) => {
      const { data: entrants } = await supabase.rpc("raffle_entrants", { p_wheel_id: w.id });
      return Array.isArray(entrants) ? entrants.length : 0;
    }),
  );
  return wheels.map((w, i) => ({ ...w, entrants: counts[i] }));
}

export type EventQuestionRow = {
  id: string;
  text: string;
  is_open: boolean;
  created_at: string;
  closed_at: string | null;
  /** Never the sender: list_question_answers() doesn't have it. */
  answers: import("@/lib/live-questions").Answer[];
};

/** The event's live questions, newest first, each with its answers (newest first). Officers only. */
export const getEventQuestions = (eventId: string) => firstRead("questions", eventId, []);

export type EventPollRow = {
  id: string;
  question: string;
  kind: import("@/lib/live-polls").PollKind;
  max_picks: number | null;
  status: import("@/lib/live-polls").PollStatus;
  created_at: string;
  revealed_at: string | null;
  live_results: boolean;
  /** The options in order, with counts only (event_poll_results()): never who voted. */
  results: import("@/lib/live-polls").PollResultRow[];
};

/** The event's polls, newest first, each with its results. Officers only. */
export const getEventPolls = (eventId: string) => firstRead("polls", eventId, []);

/** The event's teams, their members and who isn't on one (officers only; event_teams_overview()). */
export const getEventTeams = (eventId: string) => firstRead("teams", eventId, parseOverview(null));

/** Who is still at the event, and its roll call (officers only; event_presence_overview()). */
export const getEventPresence = (eventId: string) => firstRead("presence", eventId, parsePresence(null));

/** What the event's projector shows (officers only; projector_status()). Null: couldn't be read. */
export const getProjectorStatus = (eventId: string) => firstRead("projector-status", eventId, null);

/** What a live panel starts with. If the read fails the page still opens; the panel reads again by itself. */
async function firstRead<P extends Panel, E extends PanelData[P] | null>(panel: P, eventId: string, empty: E): Promise<PanelData[P] | E> {
  try {
    return await PANEL_READS[panel](await createClient(), eventId);
  } catch (e) {
    console.error(`Failed to load ${panel}`, e instanceof Error ? e.message : e);
    return empty;
  }
}
