import "server-only";
import { cacheTag } from "next/cache";
import type { Announcement } from "./announcement";
import { rows } from "./last-good";
import { publicRead } from "./public-read";
import { createPublicClient } from "./supabase/public";

const COLUMNS = "id, message, link, style, hide_after";

/**
 * The active announcement for the public banner (anon read; RLS hides it after
 * its hide-after time). Cached for a minute and refreshed immediately when an
 * officer publishes or clears (cache tag "announcement"); the banner also
 * hides itself at hide_after.
 */
export async function getActiveAnnouncement(): Promise<Announcement | null> {
  "use cache";
  cacheTag("announcement");
  return publicRead(
    "announcement",
    async () => rows<Announcement | null>(await createPublicClient().from("announcements").select(COLUMNS).maybeSingle()),
  );
}
