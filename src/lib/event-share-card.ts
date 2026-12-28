import "server-only";
import { coverFor } from "./event-covers";
import { getEventLists } from "./events";
import { CARD, cardVersion, type EventCard } from "./share-card";
import { formatDate, formatTimeRange, formatTimeRangeShort } from "./time";
import type { EventCoverImage, PublicEvent } from "./types";

/** An event's link preview: what's on it, its cover, and its address. */
export async function eventShareCard(event: PublicEvent): Promise<{ card: EventCard; cover: EventCoverImage | null; image: { url: string; width: number; height: number; alt: string } }> {
  // Same cover as the event's card and page (cached lists).
  const lists = await getEventLists();
  const listed = [...lists.upcoming, ...lists.cancelled, ...lists.past].find((e) => e.id === event.id);
  const cover = listed ? listed.cover : coverFor(event);
  const day = formatDate(event.starts_at);
  const card: EventCard = {
    title: event.title,
    when: day === formatDate(event.ends_at) ? `${day} · ${formatTimeRangeShort(event.starts_at, event.ends_at)}` : formatTimeRange(event.starts_at, event.ends_at),
    place: event.location,
    cancelled: event.state === "cancelled",
  };
  return {
    card,
    cover,
    image: {
      // ?v= is only there so apps fetch a new picture after an edit; the address ignores it.
      url: `/events/${event.id}/card.jpg?v=${cardVersion(card, cover?.src ?? "")}`,
      ...CARD,
      alt: `${card.cancelled ? "Cancelled: " : ""}${card.title}. ${card.when}, ${card.place || "location TBA"}`,
    },
  };
}
