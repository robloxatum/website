// What the live officer screens read, in one place: the browser reads the
// database directly, and the server can do the same reads for it when the
// browser can't (see lib/read-panel.ts). Every read THROWS when it fails, so a
// dropped connection is never mistaken for "there's nothing here".
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EventPollRow, EventQuestionRow, RaffleWheelRow } from "@/app/(officer)/officer/data";
import type { CheckinFlags } from "@/app/(officer)/officer/actions";
import type { Answer } from "./live-questions";
import { POLL_COLUMNS, type PollResultRow } from "./live-polls";
import { parseProjectorPayload, parseProjectorStatus, type ProjectorPayload, type ProjectorStatus } from "./projector";
import { parsePresence, type PresenceOverview } from "./presence";
import { parseOverview, type TeamsOverview } from "./teams";

export type PanelData = {
  presence: PresenceOverview;
  teams: TeamsOverview;
  questions: EventQuestionRow[];
  polls: EventPollRow[];
  /** Enough to pick a wheel and spin it. */
  wheels: Pick<RaffleWheelRow, "id" | "name" | "entrants">[];
  checkin: { count: number; flags: CheckinFlags | null };
  /** What the projector shows. */
  projector: ProjectorPayload | null;
  /** What officers' screens say about it. */
  "projector-status": ProjectorStatus;
};
export type Panel = keyof PanelData;

/** The result of a query, or an error that stops the read. */
function must<T>(what: string, { data, error }: { data: T; error: { message: string } | null }): T {
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
}

async function rows<T>(supabase: SupabaseClient, fn: string, args: Record<string, string>): Promise<T[]> {
  const data: unknown = must(fn, await supabase.rpc(fn, args));
  if (!Array.isArray(data)) throw new Error(`${fn}: no rows came back`);
  return data as T[];
}

export const readAnswers = (supabase: SupabaseClient, questionId: string) =>
  rows<Answer>(supabase, "list_question_answers", { p_question_id: questionId });

export const readPollResults = (supabase: SupabaseClient, pollId: string) =>
  rows<PollResultRow>(supabase, "event_poll_results", { p_poll_id: pollId });

export const PANEL_READS: { [P in Panel]: (supabase: SupabaseClient, eventId: string) => Promise<PanelData[P]> } = {
  presence: async (supabase, eventId) => parsePresence(must("presence", await supabase.rpc("event_presence_overview", { p_event_id: eventId }))),

  teams: async (supabase, eventId) => parseOverview(must("teams", await supabase.rpc("event_teams_overview", { p_event_id: eventId }))),

  wheels: async (supabase, eventId) => {
    const wheels = must(
      "wheels",
      await supabase.from("raffle_wheels").select("id, name").eq("event_id", eventId).order("created_at", { ascending: true }).returns<{ id: string; name: string }[]>(),
    );
    return Promise.all((wheels ?? []).map(async (w) => ({ ...w, entrants: (await rows<unknown>(supabase, "raffle_entrants", { p_wheel_id: w.id })).length })));
  },

  questions: async (supabase, eventId) => {
    const questions = must(
      "questions",
      await supabase
        .from("event_questions")
        .select("id, text, is_open, created_at, closed_at")
        .eq("event_id", eventId)
        .order("created_at", { ascending: false })
        .returns<Omit<EventQuestionRow, "answers">[]>(),
    );
    return Promise.all((questions ?? []).map(async (q) => ({ ...q, answers: await readAnswers(supabase, q.id) })));
  },

  polls: async (supabase, eventId) => {
    const polls = must(
      "polls",
      await supabase
        .from("event_polls")
        .select(POLL_COLUMNS)
        .eq("event_id", eventId)
        .order("created_at", { ascending: false })
        .returns<Omit<EventPollRow, "results">[]>(),
    );
    return Promise.all((polls ?? []).map(async (p) => ({ ...p, results: await readPollResults(supabase, p.id) })));
  },

  projector: async (supabase, eventId) => parseProjectorPayload(must("projector", await supabase.rpc("projector_view", { p_event_id: eventId }))),

  "projector-status": async (supabase, eventId) => parseProjectorStatus(must("projector status", await supabase.rpc("projector_status", { p_event_id: eventId }))),

  checkin: async (supabase, eventId) => {
    const [attendance, event] = await Promise.all([
      supabase.from("attendance").select("*", { count: "exact", head: true }).eq("event_id", eventId),
      supabase
        .from("events")
        .select("state, checkin_open, checkin_reopened, checkin_reopened_until, ends_at")
        .eq("id", eventId)
        .maybeSingle<CheckinFlags>(),
    ]);
    must("attendance", attendance);
    return { count: attendance.count ?? 0, flags: must("event", event) };
  },
};

export const isPanel = (value: unknown): value is Panel => typeof value === "string" && Object.hasOwn(PANEL_READS, value);
