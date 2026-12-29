import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { withCovers } from "./event-covers";
import { rows } from "./last-good";
import { publicRead } from "./public-read";
import { createPublicClient } from "./supabase/public";
import type { EventStatus, ListedEvent, PublicEvent } from "./types";

/** Past-event attendance is only shown publicly once it reaches this. */
export const MIN_PUBLIC_COUNT = 10;

const PUBLIC_COLUMNS =
  "id, title, description, location, starts_at, ends_at, category, capacity, state, flyer_path, flyer_width, flyer_height, cover_path, cover_width, cover_height, updated_at";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function eventStatus(e: Pick<PublicEvent, "starts_at" | "ends_at" | "state">, now = Date.now()): EventStatus {
  if (e.state === "cancelled") return "cancelled";
  if (new Date(e.ends_at).getTime() <= now) return "completed";
  if (new Date(e.starts_at).getTime() <= now) return "live";
  return "upcoming";
}

/**
 * Aggregate attendance per ENDED event (never live/upcoming), hidden below
 * MIN_PUBLIC_COUNT so small events don't look empty.
 */
async function getPastEventCounts(): Promise<Map<string, number>> {
  const counts = rows<{ event_id: string; attendance: number }[]>(await createPublicClient().rpc("public_past_event_counts"));
  return new Map(
    counts
      .filter((r) => r.attendance >= MIN_PUBLIC_COUNT)
      .map((r) => [r.event_id, r.attendance]),
  );
}

/**
 * All public events (archived ones aren't; RLS): upcoming (includes live: not
 * yet ended), cancelled ones that would still be ahead, and past (newest
 * first). Cached; officers' edits refresh it. If the database doesn't answer,
 * the last good list stays up, never an empty one (lib/last-good.ts).
 */
export async function getEventLists(): Promise<{ upcoming: ListedEvent[]; cancelled: ListedEvent[]; past: ListedEvent[] }> {
  "use cache";
  cacheTag("events");
  const { list, counts } = await publicRead(
    "events",
    async () => {
      const [events, counts] = await Promise.all([
        createPublicClient().from("events").select(PUBLIC_COLUMNS).order("starts_at", { ascending: true }).limit(500),
        getPastEventCounts(),
      ]);
      return { list: rows<PublicEvent[]>(events), counts };
    },
  );

  const now = Date.now();
  const events = list.map((e) => {
    const status = eventStatus(e, now);
    return { ...e, status, attendance: status === "completed" ? (counts.get(e.id) ?? null) : null };
  });
  // Covers are picked per list, in display order, so neighbouring cards differ.
  const ended = (e: PublicEvent) => new Date(e.ends_at).getTime() <= now;
  return {
    upcoming: withCovers(events.filter((e) => !ended(e) && e.status !== "cancelled")),
    cancelled: withCovers(events.filter((e) => !ended(e) && e.status === "cancelled")),
    past: withCovers(events.filter(ended).reverse()),
  };
}

/** With the recap link: only the event page uses it, and only once the event is over. */
export async function getPublicEvent(id: string): Promise<(PublicEvent & { recap_url: string | null }) | null> {
  "use cache";
  cacheTag("events");
  if (!UUID.test(id)) {
    cacheLife("minutes");
    return null;
  }
  return publicRead(
    `event ${id.toLowerCase()}`,
    async () => rows<(PublicEvent & { recap_url: string | null }) | null>(await createPublicClient().from("events").select(`${PUBLIC_COLUMNS}, recap_url`).eq("id", id).maybeSingle()),
  );
}

export function isUuid(id: string) {
  return UUID.test(id);
}
