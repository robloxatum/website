"use server";

import { refresh } from "next/cache";
import { getProfile } from "@/lib/auth";
import { refreshPublicPages } from "@/lib/refresh-cache";
import { SITE_CONTENT_TAG } from "@/lib/site-content-data";
import { createClient } from "@/lib/supabase/server";

/** Opens or closes the Get involved form. The database also only lets officers, and logs who did it. */
export async function setInvolvedOpen(open: boolean): Promise<{ error?: string }> {
  const profile = await getProfile();
  if (!profile?.is_officer) return { error: "Only officers can do that. Reload the page and sign in again." };
  const supabase = await createClient();
  if (open) {
    const { count, error } = await supabase.from("involved_roles").select("id", { count: "exact", head: true }).eq("removed", false);
    if (error) return { error: "Couldn't open the form. Please try again." };
    if (!count) return { error: "Add a committee or role on Site content first." };
  }
  const { data, error } = await supabase.from("involved_form").update({ is_open: open === true }).eq("id", true).select("id");
  if (error || !data?.length) return { error: `Couldn't ${open ? "open" : "close"} the form. Please try again.` };
  refreshPublicPages(SITE_CONTENT_TAG);
  refresh();
  return {};
}
