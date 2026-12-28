"use server";

import { refresh } from "next/cache";
import { getProfile } from "@/lib/auth";
import { readAnswer } from "@/lib/involved";
import { createClient } from "@/lib/supabase/server";

export type InvolvedAnswerState = { error?: string; saved?: boolean };

const SIGN_IN = "You're signed out. Reload the page and sign in again.";

/** The member's own answer, new or changed. The database checks everything again. */
export async function saveInvolvedAnswer(_prev: InvolvedAnswerState, formData: FormData): Promise<InvolvedAnswerState> {
  if (!(await getProfile())) return { error: SIGN_IN };
  const answer = readAnswer(formData.getAll("role"), formData.get("why"));
  if ("error" in answer) return { error: answer.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_involved_answer", { p_roles: answer.ok.roles, p_why: answer.ok.why });
  if (error) {
    if (error.message === "form_closed") return { error: "The form just closed, so this wasn't saved." };
    if (error.message === "roles_changed") return { error: "The list just changed, so this wasn't saved. Reload the page to see the new one." };
    if (error.code === "42501") return { error: SIGN_IN };
    console.error("Failed to save a Get involved answer", error.message);
    return { error: "Couldn't save your answer. Please try again." };
  }
  refresh();
  return { saved: true };
}

/** Deletes the member's own answer (also when the form is closed). */
export async function withdrawInvolvedAnswer(): Promise<{ error?: string }> {
  const profile = await getProfile();
  if (!profile) return { error: SIGN_IN };
  const supabase = await createClient();
  const { error } = await supabase.from("involved_answers").delete().eq("user_id", profile.id);
  if (error) {
    console.error("Failed to withdraw a Get involved answer", error.message);
    return { error: "Couldn't withdraw your answer. Please try again." };
  }
  refresh();
  return {};
}
