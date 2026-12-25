import { ArrowRight, CalendarDays, Clock3, MapPin, Users } from "lucide-react";
import Link from "next/link";
import { EventCover } from "@/components/art/Art";
import { formatDate, formatTime } from "@/lib/time";
import type { ListedEvent } from "@/lib/types";
import { CategoryBadge, StatusPill } from "./Primitives";
import { cardInteractive } from "./styles";

export function EventMeta({ event, className = "" }: { event: Pick<ListedEvent, "starts_at" | "location">; className?: string }) {
  return (
    <div className={`space-y-1.5 text-sm text-fg-2 ${className}`}>
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <span className="inline-flex items-center gap-1.5">
          <CalendarDays aria-hidden="true" className="size-4 text-fg-3" />
          {formatDate(event.starts_at)}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Clock3 aria-hidden="true" className="size-4 text-fg-3" />
          {formatTime(event.starts_at)}
        </span>
      </p>
      <p className="flex items-center gap-1.5">
        <MapPin aria-hidden="true" className="size-4 shrink-0 text-fg-3" />
        <span className="truncate">{event.location || "Location TBA"}</span>
      </p>
    </div>
  );
}

/**
 * Public event card with its cover (home and /events). A compact row with a
 * small 2:1 thumbnail on phones, a tall card with the cover on top from sm up.
 *  - layout "wide": from sm up the cover sits on the left and the details on the
 *    right, for a single card that fills a whole row.
 *  - alignTitles: the title always takes two lines' height from sm up, so the
 *    date/time/location rows line up across cards side by side even when one
 *    title wraps.
 */
export function EventCard({
  event,
  headingLevel = "h3",
  layout = "card",
  alignTitles = false,
}: {
  event: ListedEvent;
  headingLevel?: "h2" | "h3";
  layout?: "card" | "wide";
  alignTitles?: boolean;
}) {
  const Heading = headingLevel;
  const wide = layout === "wide";
  return (
    <Link
      href={`/events/${event.id}`}
      className={`group flex h-full gap-3 overflow-hidden p-3 sm:gap-0 sm:p-0 ${wide ? "sm:flex-row" : "sm:flex-col"} ${cardInteractive}`}
    >
      <EventCover
        category={event.category}
        cover={event.cover}
        className={`aspect-[2/1] w-32 shrink-0 self-start rounded-xl sm:rounded-none ${
          wide ? "sm:aspect-auto sm:min-h-48 sm:w-2/5 sm:self-stretch" : "sm:w-full"
        }`}
        sizes={wide ? "(min-width: 1024px) 360px, (min-width: 640px) 40vw, 128px" : "(min-width: 1024px) 360px, (min-width: 640px) 50vw, 128px"}
      />
      <div className={`relative flex min-w-0 flex-1 flex-col ${wide ? "sm:p-5" : "sm:p-4 sm:pt-0"}`}>
        <CategoryBadge category={event.category} className={`relative self-start ${wide ? "" : "sm:-mt-3"}`} />
        <Heading
          className={`mt-1.5 line-clamp-2 text-base leading-snug text-fg sm:mt-2 sm:text-lg ${alignTitles ? "sm:min-h-[2lh]" : ""}`}
        >
          {event.title}
        </Heading>
        <EventMeta event={event} className="mt-1.5 sm:mt-2" />
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-3 sm:pt-4">
          {event.status === "completed" && event.attendance !== null ? (
            <span className="inline-flex items-center gap-1.5 text-sm text-fg-2">
              <Users aria-hidden="true" className="size-4 text-fg-3" />
              {event.attendance} attended
            </span>
          ) : (
            <StatusPill status={event.status} />
          )}
          {event.status === "completed" ? (
            event.attendance !== null && <StatusPill status="completed" />
          ) : (
            <span className="inline-flex items-center gap-1 text-sm font-semibold text-maize">
              Details
              <ArrowRight aria-hidden="true" className="size-4 transition-transform duration-200 group-hover:translate-x-0.5" />
            </span>
          )}
        </div>
      </div>
    </Link>
  );
}

/** Grid of event cards. */
export function EventGrid({ events, headingLevel = "h3" }: { events: ListedEvent[]; headingLevel?: "h2" | "h3" }) {
  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3">
      {events.map((event) => (
        <li key={event.id}>
          <EventCard event={event} headingLevel={headingLevel} alignTitles={events.length > 1} />
        </li>
      ))}
    </ul>
  );
}

/** Compact "next event" row with a date block (used on /join). */
export function NextEventRow({ event }: { event: ListedEvent }) {
  const [weekday, rest] = formatDate(event.starts_at).split(", ");
  const [month, day] = (rest ?? "").split(" ");
  return (
    <Link
      href={`/events/${event.id}`}
      className={`flex items-center gap-4 p-3 pr-4 ${cardInteractive}`}
    >
      <div className="flex w-14 shrink-0 flex-col items-center rounded-xl bg-maize py-1.5 text-navy">
        <span className="text-[11px] font-bold uppercase">{weekday}</span>
        <span className="font-display text-2xl leading-none font-extrabold">{day}</span>
        <span className="text-[11px] font-bold uppercase">{month}</span>
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold tracking-wider text-maize uppercase">
          {event.status === "live" ? "Happening now" : "Next event"}
        </p>
        <p className="truncate font-display text-base font-bold text-fg">{event.title}</p>
        <p className="truncate text-sm text-fg-2">
          {formatTime(event.starts_at)} · {event.location || "Location TBA"}
        </p>
      </div>
      <ArrowRight aria-hidden="true" className="size-5 shrink-0 text-fg-3" />
    </Link>
  );
}
