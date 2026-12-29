"use server";

import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { isUuid } from "@/lib/events";
import { RSVP_PARAM } from "@/lib/rsvp";
import { createClient } from "@/lib/supabase/server";

/**
 * "I'm going" as a plain form, for a page whose scripts haven't started
 * (RsvpToggle does it itself otherwise). RLS decides, as there. The answer is
 * a plain page that says whether they're going, from the database.
 */
export async function rsvpForm(formData: FormData): Promise<void> {
  const eventId = String(formData.get("event") ?? "");
  if (!isUuid(eventId)) redirect("/events");
  const user = await getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/events/${eventId}?${RSVP_PARAM}=1`)}`);
  const supabase = await createClient();
  const { error } =
    formData.get("going") === "no"
      ? await supabase.from("event_rsvps").delete().eq("event_id", eventId).eq("user_id", user.id)
      : await supabase.from("event_rsvps").upsert({ event_id: eventId }, { onConflict: "event_id,user_id", ignoreDuplicates: true });
  const problem = !error ? "" : error.code === "42501" ? "closed" : error.message === "rate_limited" ? "limit" : "failed";
  redirect(`/rsvp?event=${eventId}${problem && `&problem=${problem}`}`);
}
