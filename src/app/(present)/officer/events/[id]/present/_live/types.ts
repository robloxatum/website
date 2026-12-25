import type { SupabaseClient } from "@supabase/supabase-js";
import type { CheckinFlags } from "@/app/(officer)/officer/actions";

export type PresenterBase = {
  eventId: string;
  eventTitle: string;
  /** Null only if the event has no code (then it shows as closed). */
  code: string | null;
  checkinUrl: string;
  initialCount: number;
  initialFlags: CheckinFlags;
};

export type PresenterQuestion = { id: string; text: string; is_open: boolean };

/** The question (officers only: RLS), or null if it was deleted (throws if it couldn't be read). No answers: those load only when shown. */
export async function loadPresenterQuestion(supabase: SupabaseClient, eventId: string, questionId: string): Promise<PresenterQuestion | null> {
  const { data, error } = await supabase
    .from("event_questions")
    .select("id, text, is_open")
    .eq("id", questionId)
    .eq("event_id", eventId)
    .maybeSingle<PresenterQuestion>();
  if (error) throw new Error(`question: ${error.message}`);
  return data ?? null;
}
