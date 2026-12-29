"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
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
  // Teams with auto-assign: check_in() places them unless someone else is being
  // placed at that moment; then this does, waiting its turn (after the response:
  // the check-in never waits for it, and the team card updates live).
  const eventId = result.event?.id;
  if (result.status === "ok" && eventId) {
    after(async () => {
      const { error: placeError } = await supabase.rpc("place_me_on_team", { p_event_id: eventId });
      if (placeError) console.error("place_me_on_team failed", placeError.message); // officers can still Assign newcomers
    });
  }
  // The nav swaps Check In for Play during a live event you're checked in to.
  if (result.status === "ok" || result.status === "already_checked_in") refresh();
  return result;
}

/**
 * The same, from the page's plain form: it works before (or without) the page's
 * scripts. Checked in: a plain page that says so, from the database. Not: back
 * to the form, which says why.
 */
export async function checkInForm(formData: FormData): Promise<void> {
  const code = normalizeCode(String(formData.get("code") ?? "")).slice(0, 5);
  const { status, event } = await checkIn(code);
  const again = code ? `code=${encodeURIComponent(code)}` : "";
  if (status === "not_signed_in") redirect(`/login?next=${encodeURIComponent(`/checkin${again && `?${again}`}`)}`);
  if ((status === "ok" || status === "already_checked_in") && event) redirect(`/checkin/done?event=${event.id}`);
  redirect(`/checkin?problem=${status}&${again}`);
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

export type VoteResult = { ok?: true; error?: string; already?: true; closed?: true };

/**
 * Vote ONCE in a live poll. public.vote_event_poll() checks you're checked in
 * to the event, the poll is open, every option is from this poll and how many
 * you picked. Votes are anonymous, and members never see results or counts.
 */
export async function votePoll(pollId: string, optionIds: string[]): Promise<VoteResult> {
  const user = await getUser();
  if (!user) return { error: "Sign in first." };
  if (!isUuid(pollId)) return { error: "Unknown poll." };
  const picks = Array.isArray(optionIds) ? optionIds.map(String).slice(0, 8) : [];
  if (picks.length === 0) return { error: "Pick an option first." };
  if (!picks.every(isUuid)) return { error: "Unknown option." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("vote_event_poll", { p_poll_id: pollId, p_option_ids: picks });
  if (!error) return { ok: true };
  if (/already voted/i.test(error.message)) return { error: "You already voted in this poll.", already: true };
  if (/closed/i.test(error.message)) return { error: "This poll just closed.", closed: true };
  if (error.code === "42501") return { error: "Only members checked in to this event can vote." };
  if (error.code === "22023") return { error: `${error.message}.` };
  return { error: "Couldn't send your vote. Please try again." };
}
