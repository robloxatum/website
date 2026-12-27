import { CalendarDays, Gamepad, Hand, MapPin, Users } from "lucide-react";
import Link from "next/link";
import { EventCover } from "@/components/art/Art";
import { CategoryBadge, StatusPill } from "@/components/ui/Primitives";
import { button, card } from "@/components/ui/styles";
import { coverFor } from "@/lib/event-covers";
import { eventStatus } from "@/lib/events";
import { formatDate, formatTimeRange } from "@/lib/time";
import type { OfficerEventWithCount } from "../data";
import { CapacityMeter } from "./CapacityMeter";
import { CheckinToggle } from "./CheckinControls";

export function attendanceCount(e: OfficerEventWithCount) {
  return e.attendance[0]?.count ?? 0;
}

export function rsvpCount(e: OfficerEventWithCount) {
  return e.event_rsvps?.[0]?.count ?? 0;
}

/** "12 going" or "12 / 40 going" (officers only; RSVPs are never public). */
export function RsvpCount({ count, capacity, className = "" }: { count: number; capacity: number | null; className?: string }) {
  return (
    <p className={`inline-flex items-center gap-1.5 text-sm text-fg-2 ${className}`}>
      <Hand aria-hidden="true" className="size-4 text-fg-3" />
      <span>
        <span className="font-semibold text-fg tabular-nums">{count}</span>
        {capacity ? <> / {capacity}</> : null} going <span className="text-fg-3">(RSVP)</span>
      </span>
    </p>
  );
}

/**
 * Upcoming / live event with check-in controls (dashboard and events list).
 * `headingLevel`: h2 where the cards sit right under the page's h1 (the Events page).
 */
export function OfficerEventCard({ event, highlight = false, headingLevel: Heading = "h3" }: { event: OfficerEventWithCount; highlight?: boolean; headingLevel?: "h2" | "h3" }) {
  const status = eventStatus(event);
  const next = highlight && status !== "live";
  return (
    <article className={`${card} p-4 ${highlight ? "border-maize/40" : ""}`}>
      <div className="flex gap-4">
        <EventCover category={event.category} cover={coverFor(event)} className="aspect-[2/1] w-24 shrink-0 self-start rounded-xl sm:w-32" sizes="128px" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {next && <span className="rounded-md bg-maize px-2 py-0.5 text-[11px] font-bold tracking-wider text-navy uppercase">Next up</span>}
            <CategoryBadge category={event.category} className={next ? "bg-elevated! text-fg!" : ""} />
            <StatusPill status={status} />
          </div>
          <Heading className="mt-1.5 text-lg leading-snug">
            <Link href={`/officer/events/${event.id}`} className="text-fg hover:text-maize">
              {event.title}
            </Link>
          </Heading>
          <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-fg-2">
            <span className="inline-flex items-center gap-1.5">
              <CalendarDays aria-hidden="true" className="size-4 text-fg-3" />
              {formatDate(event.starts_at)} · {formatTimeRange(event.starts_at, event.ends_at)}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <MapPin aria-hidden="true" className="size-4 text-fg-3" />
              {event.location || "Location TBA"}
            </span>
          </p>
        </div>
      </div>
      {/* Checked in + RSVPs: side by side with a gap, wrapping on narrow cards; the capacity bar takes its own row. */}
      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line/50 pt-4">
        <CapacityMeter count={attendanceCount(event)} capacity={event.capacity} className={event.capacity ? "w-full" : ""} />
        <RsvpCount count={rsvpCount(event)} capacity={event.capacity} />
      </div>
      {/* Cancelled: check-in stays closed (the database closes it too). */}
      {event.state === "active" && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <CheckinToggle
            key={`${event.checkin_open}-${event.checkin_reopened_until}-${event.ends_at}`}
            eventId={event.id}
            startsAt={event.starts_at}
            initial={{ state: event.state, checkin_open: event.checkin_open, checkin_reopened: event.checkin_reopened, checkin_reopened_until: event.checkin_reopened_until, ends_at: event.ends_at }}
          />
          <Link href={`/officer/events/${event.id}?tab=remote`} className={button({ variant: "secondary", size: "sm" })}>
            <Gamepad aria-hidden="true" />
            Remote<span className="sr-only"> for {event.title}</span>
          </Link>
        </div>
      )}
    </article>
  );
}

/** Compact row for past events. */
export function PastEventRow({ event }: { event: OfficerEventWithCount }) {
  return (
    <Link href={`/officer/events/${event.id}`} className="flex items-center gap-3 rounded-xl p-2 transition-colors hover:bg-white/[0.04]">
      <EventCover category={event.category} cover={coverFor(event)} className="aspect-[2/1] w-24 shrink-0 rounded-lg" sizes="96px" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-display font-bold text-fg">{event.title}</p>
        <p className="mt-0.5 flex flex-wrap gap-x-3 text-sm text-fg-2">
          <span className="inline-flex items-center gap-1"><CalendarDays aria-hidden="true" className="size-3.5 text-fg-3" />{formatDate(event.starts_at)}</span>
          <span className="inline-flex items-center gap-1"><Users aria-hidden="true" className="size-3.5 text-fg-3" />{attendanceCount(event)}</span>
          {event.state !== "active" && <span className="font-semibold text-fg-2">{event.state === "cancelled" ? "Cancelled" : "Archived"}</span>}
        </p>
      </div>
    </Link>
  );
}
