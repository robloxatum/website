import type { SupabaseClient } from "@supabase/supabase-js";
import type { PollKind, PollStatus } from "@/lib/live-polls";

export type ProjectorPoll = {
  id: string;
  question: string;
  kind: PollKind;
  max_picks: number | null;
  status: PollStatus;
  revealed: boolean;
  live_results: boolean;
  options: { id: string; position: number; text: string }[];
  /** Quiz only (officers set it). Shown on screen only once revealed. */
  correct_position: number | null;
};

/**
 * The poll and its options, officers only (RLS), or null if it was deleted.
 * No counts: those load only when shown. Throws if it couldn't be read: a
 * dropped connection must never look like a deleted poll.
 */
export async function loadProjectorPoll(supabase: SupabaseClient, eventId: string, pollId: string): Promise<ProjectorPoll | null> {
  const { data, error } = await supabase
    .from("event_polls")
    .select("id, question, kind, max_picks, status, revealed_at, live_results, correct_position, event_poll_options(id, position, text)")
    .eq("id", pollId)
    .eq("event_id", eventId)
    .maybeSingle<{
      id: string;
      question: string;
      kind: PollKind;
      max_picks: number | null;
      status: PollStatus;
      revealed_at: string | null;
      live_results: boolean;
      correct_position: number | null;
      event_poll_options: { id: string; position: number; text: string }[];
    }>();
  if (error) throw new Error(`poll: ${error.message}`);
  if (!data) return null;
  const { revealed_at, event_poll_options, ...rest } = data;
  return { ...rest, revealed: !!revealed_at, options: [...event_poll_options].sort((a, b) => a.position - b.position) };
}
