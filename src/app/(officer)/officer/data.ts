import "server-only";
import { sortServers, type GameServer } from "@/lib/game-links";
import { POLL_COLUMNS } from "@/lib/live-polls";
import { parsePresence, type PresenceOverview } from "@/lib/presence";
import { parseOverview, type TeamsOverview } from "@/lib/teams";
import type { Role } from "@/lib/roles";
import { createClient } from "@/lib/supabase/server";
import type { OfficerEvent } from "@/lib/types";

export const OFFICER_EVENT_COLUMNS =
  "id, title, description, location, starts_at, ends_at, category, capacity, state, flyer_path, flyer_width, flyer_height, cover_path, cover_width, cover_height, checkin_open, checkin_reopened, checkin_reopened_until, checkin_is_open";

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
  action:
    | "checkin_removed" | "manual_entry_removed" | "manual_entry_added" | "raffle_win_skipped"
    | "officer_added" | "officer_removed" | "role_changed" | "account_deleted"
    | "members_exported" | "attendance_exported" | "backup_exported"
    | "marked_here" | "marked_left" | "mark_cleared" | "no_answers_marked_left";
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
};

export const AUDIT_PAGE = 100;

/** One event's log, or everything (null), newest first. Owner only (owner_audit_log() refuses anyone else). */
export async function getAuditLog(eventId: string | null, before: number | null = null): Promise<AuditRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("owner_audit_log", { p_event_id: eventId, p_before: before, p_limit: AUDIT_PAGE });
  if (error) console.error("Failed to load the activity log", error.message);
  return (data ?? []) as AuditRow[];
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
  /** How many are on the wheel now (eligible, not yet won it). */
  entrants: number;
};

/** The event's raffle wheels, oldest first, each with its draws (newest first). Officers only (RLS). */
export async function getRaffleWheels(eventId: string): Promise<RaffleWheelRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("raffle_wheels")
    .select(
      "id, name, created_at, raffle_draws(id, status, drawn_at, shown_at, " +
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
export async function getEventQuestions(eventId: string): Promise<EventQuestionRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("event_questions")
    .select("id, text, is_open, created_at, closed_at")
    .eq("event_id", eventId)
    .order("created_at", { ascending: false })
    .returns<Omit<EventQuestionRow, "answers">[]>();
  if (error) console.error("Failed to load questions", error.message);
  const questions = data ?? [];
  const answers = await Promise.all(
    questions.map(async (q) => {
      const { data: rows } = await supabase.rpc("list_question_answers", { p_question_id: q.id });
      return Array.isArray(rows) ? (rows as EventQuestionRow["answers"]) : [];
    }),
  );
  return questions.map((q, i) => ({ ...q, answers: answers[i] }));
}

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
export async function getEventPolls(eventId: string): Promise<EventPollRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("event_polls")
    .select(POLL_COLUMNS)
    .eq("event_id", eventId)
    .order("created_at", { ascending: false })
    .returns<Omit<EventPollRow, "results">[]>();
  if (error) console.error("Failed to load polls", error.message);
  const polls = data ?? [];
  const results = await Promise.all(
    polls.map(async (p) => {
      const { data: rows } = await supabase.rpc("event_poll_results", { p_poll_id: p.id });
      return Array.isArray(rows) ? (rows as EventPollRow["results"]) : [];
    }),
  );
  return polls.map((p, i) => ({ ...p, results: results[i] }));
}

/** The event's teams, their members and who isn't on one (officers only; event_teams_overview()). */
export async function getEventTeams(eventId: string): Promise<TeamsOverview> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("event_teams_overview", { p_event_id: eventId });
  if (error) console.error("Failed to load teams", error.message);
  return parseOverview(data);
}

/** Who is still at the event, and its roll call (officers only; event_presence_overview()). */
export async function getEventPresence(eventId: string): Promise<PresenceOverview> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("event_presence_overview", { p_event_id: eventId });
  if (error) console.error("Failed to load who is here", error.message);
  return parsePresence(data);
}
