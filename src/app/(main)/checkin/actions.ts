"use server";

import { refresh } from "next/cache";
import { getUser } from "@/lib/auth";
import { normalizeCode } from "@/lib/checkin-state";
import { isUuid } from "@/lib/events";
import { answerError, cleanText } from "@/lib/live-questions";
import { createClient } from "@/lib/supabase/server";
import type { CheckinResult } from "@/lib/types";

/** Check-in is validated and recorded entirely by public.check_in() in Postgres. */
export async function checkIn(rawCode: string): Promise<CheckinResult> {
  const user = await getUser();
  if (!user) return { status: "not_signed_in", event_title: null };

  const code = normalizeCode(String(rawCode ?? "")).slice(0, 10);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("check_in", { p_code: code });

  if (error || !data) {
    console.error("check_in failed", error?.message);
    return { status: "error", event_title: null };
  }
  const result = data as CheckinResult;
  // The nav swaps Check In for Play during a live event you're checked in to.
  if (result.status === "ok" || result.status === "already_checked_in") refresh();
  return result;
}

export type AnswerResult = { ok?: true; error?: string; already?: true; closed?: true };

/**
 * Send ONE answer to a live question. public.answer_event_question() checks
 * you're checked in to the event, the question is open and you haven't
 * answered it. Answers are anonymous: nothing ever shows who sent one.
 */
export async function answerQuestion(questionId: string, rawText: string): Promise<AnswerResult> {
  const user = await getUser();
  if (!user) return { error: "Sign in first." };
  if (!isUuid(questionId)) return { error: "Unknown question." };
  const text = cleanText(rawText);
  const problem = answerError(text);
  if (problem) return { error: problem };
  const supabase = await createClient();
  const { error } = await supabase.rpc("answer_event_question", { p_question_id: questionId, p_text: text });
  if (!error) return { ok: true };
  if (/already answered/i.test(error.message)) return { error: "You already answered this question.", already: true };
  if (/closed/i.test(error.message)) return { error: "This question just closed.", closed: true };
  if (error.code === "42501") return { error: "Only members checked in to this event can answer." };
  return { error: "Couldn't send your answer. Please try again." };
}
