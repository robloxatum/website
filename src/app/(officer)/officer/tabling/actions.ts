"use server";

import { getProfile } from "@/lib/auth";
import { sanitizeLabel } from "@/lib/flyer-links";
import { createClient } from "@/lib/supabase/server";

const NOT_OFFICER = "Only officers can do that. Reload the page and sign in again.";

/** Starts a session, or finds the one already running with this label. */
export async function startTabling(raw: string): Promise<{ error?: string }> {
  if (!(await getProfile())?.is_officer) return { error: NOT_OFFICER };
  const label = sanitizeLabel(String(raw ?? ""));
  if (!label) return { error: "Give it a label with letters or numbers, like winterfest-27." };
  if (label === "unknown") return { error: "“unknown” is what sign-ups without a label count as. Pick another." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("start_tabling", { p_label: label });
  if (!error) return {};
  console.error("Failed to start a tabling session", error.message);
  return { error: "Couldn't start it. Please try again." };
}

export async function endTabling(id: string): Promise<{ error?: string }> {
  if (!(await getProfile())?.is_officer) return { error: NOT_OFFICER };
  const supabase = await createClient();
  const { error } = await supabase.rpc("end_tabling", { p_id: id });
  if (!error) return {};
  console.error("Failed to end a tabling session", error.message);
  return { error: "Couldn't end it. Please try again." };
}
