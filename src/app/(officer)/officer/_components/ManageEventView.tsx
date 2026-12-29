import { BarChart3, CalendarCog, ChartNoAxesColumn, Check, Download, Hand, MessageCircleQuestion, QrCode, RefreshCw, Swords, Ticket, Trash2, Users } from "lucide-react";
import Link from "next/link";
import { Alert } from "@/components/ui/Alert";
import { Avatar } from "@/components/ui/Avatar";
import type { GameServer } from "@/lib/game-links";
import { EmptyState } from "@/components/ui/Blocks";
import { CategoryBadge, StatusPill } from "@/components/ui/Primitives";
import { button, card } from "@/components/ui/styles";
import { isCheckinOpen } from "@/lib/checkin-state";
import { defaultEventTab } from "@/lib/event-tabs";
import { eventVersion } from "@/lib/event-version";
import { eventStatus } from "@/lib/events";
import { uploadedCoverOf } from "@/lib/event-covers";
import { flyerOf } from "@/lib/flyers";
import type { OfficerEvent } from "@/lib/types";
import { officerName } from "@/lib/names";
import { formatDate, formatDateTime, formatLongDate, formatTime, formatTimeRange, hasPassed, toClubInputValue } from "@/lib/time";
import { deleteEvent, ownerRemoveAttendance, regenerateCode, setEventState } from "../actions";
import { ActionButton } from "./ActionButton";
import { ActivityLog } from "./ActivityLog";
import { AddAttendee } from "./AddAttendee";
import { EventConsole, LiveCapacity, LiveCheckinToggle } from "./EventConsole";
import { EventForm } from "./EventForm";
import type { AttendeeRow, AuditRow, EventPollRow, EventQuestionRow, RaffleWheelRow, RsvpRow } from "../data";
import { GameServersControl } from "./GameServersControl";
import { LiveCode } from "./LiveCode";
import { LivePollsPanel } from "./LivePollsPanel";
import { LiveQuestionsPanel } from "./LiveQuestionsPanel";
import { RaffleSection } from "./RaffleSection";
import { RemoveCheckin } from "./RemoveCheckin";
import { OpenOnDevice, ShowOnProjector } from "./Projector";
import { SectionIntro } from "./SectionIntro";
import { TeamsPanel } from "./TeamsPanel";
import { PresenceButtons, PresenceProvider } from "./Presence";
import type { PresenceOverview } from "@/lib/presence";
import type { ProjectorStatus } from "@/lib/projector";
import type { TeamsOverview } from "@/lib/teams";

const th = "px-4 py-3 text-xs font-semibold tracking-wider text-fg-3 uppercase";

export function ManageEventView({
  event,
  code,
  attendees,
  gameServers,
  rsvps,
  raffleWheels,
  questions,
  polls,
  teams,
  presence,
  projector,
  saved,
  isOwner,
  auditLog,
}: {
  event: OfficerEvent;
  code: string | null;
  attendees: (AttendeeRow & { avatar?: string | null })[];
  gameServers: GameServer[];
  rsvps: (RsvpRow & { avatar?: string | null })[];
  raffleWheels: RaffleWheelRow[];
  questions: EventQuestionRow[];
  polls: EventPollRow[];
  teams: TeamsOverview;
  presence: PresenceOverview;
  projector: ProjectorStatus | null;
  saved: boolean;
  /** The owner can mark members as attended and undo those entries. */
  isOwner: boolean;
  /** Owner only; empty for officers. */
  auditLog: AuditRow[];
}) {
  const checkedIn = new Set(attendees.map((a) => a.user_id));
  return (
    <div>
      <div className="mb-3 sm:mb-5">
        <div className="flex flex-wrap items-center gap-2">
          <CategoryBadge category={event.category} />
          {event.state === "archived" ? (
            <span className="rounded-full border border-line px-2.5 py-1 text-xs font-semibold text-fg-2">Archived</span>
          ) : (
            <StatusPill status={eventStatus(event)} />
          )}
        </div>
        <h1 className="mt-1.5 text-2xl leading-tight text-fg sm:text-4xl">{event.title}</h1>
        <p className="mt-1 text-sm text-fg-2 sm:text-base">
          {formatLongDate(event.starts_at)} · {formatTimeRange(event.starts_at, event.ends_at)}
          {event.location && ` · ${event.location}`}
        </p>
      </div>

      <PresenceProvider eventId={event.id} initial={presence}>
      <EventConsole
        eventId={event.id}
        startsAt={event.starts_at}
        projector={projector}
        state={event.state}
        initialFlags={{ state: event.state, checkin_open: event.checkin_open, checkin_reopened: event.checkin_reopened, checkin_reopened_until: event.checkin_reopened_until, ends_at: event.ends_at }}
        initialCount={attendees.length}
        defaultTab={defaultEventTab(event, isCheckinOpen(event))}
        saved={saved}
        remote={{ polls, questions, teams, wheels: raffleWheels }}
        tabs={[
          {
            id: "checkin",
            label: "Check-in",
            icon: <QrCode aria-hidden="true" />,
            content: (
              <>
                {/* Check-in */}
                <section className={`${card} relative overflow-hidden p-5 sm:p-6`}>
                  <div className="absolute inset-0 bg-[radial-gradient(circle_at_100%_0%,rgb(240_196_19/0.12),transparent_55%)]" />
                  <div className="relative space-y-5">
                    <h2 className="text-xl text-fg">Check-in</h2>
                    <div className="flex flex-wrap items-end gap-6">
                      <div>
                        <p className="text-xs font-semibold tracking-wider text-fg-3 uppercase">Code</p>
                        <LiveCode eventId={event.id} initial={code} />
                      </div>
                      <div className="flex flex-wrap gap-3">
                        <ActionButton
                          action={regenerateCode.bind(null, event.id)}
                          confirmText="Make a new code? The old code and QR stop working immediately."
                          className={button({ variant: "secondary" })}
                        >
                          <RefreshCw aria-hidden="true" />
                          New code
                        </ActionButton>
                        {event.state === "active" && <ShowOnProjector view="idle" name="check-in QR" primary />}
                        <OpenOnDevice href={`/officer/events/${event.id}/present`} name="check-in QR" />
                      </div>
                    </div>
                    <p className="text-sm text-fg-2">
                      While the QR is on a screen and check-in is on, the code changes every minute. Each old code works for 3
                      more minutes.
                    </p>
                    <LiveCapacity capacity={event.capacity} />
                    <div className="border-t border-line/50 pt-4">
                      {event.state === "active" ? (
                        <LiveCheckinToggle />
                      ) : (
                        <p className="text-sm text-fg-2">Check-in is closed because this event is {event.state}.</p>
                      )}
                    </div>
                  </div>
                </section>

                {/* Live game servers (members checked in see them while the event is on) */}
                <section className={`${card} p-5 sm:p-6`}>
                  <h2 className="text-xl text-fg">Game servers</h2>
                  <SectionIntro about="game servers" summary="Everyone checked in gets a Join button.">
                    Add one or more Roblox private server links. Members who are checked in get a Join button for each on their phone
                    or laptop while the event is on. It updates live as you add, edit, reorder, mark full or remove servers.
                  </SectionIntro>
                  <GameServersControl eventId={event.id} servers={gameServers} />
                </section>

              </>
            ),
          },
          {
            id: "raffle",
            label: "Raffle",
            icon: <Ticket aria-hidden="true" />,
            count: raffleWheels.length,
            content: (
              <>
                <RaffleSection eventId={event.id} wheels={raffleWheels} />
              </>
            ),
          },
          {
            id: "polls",
            label: "Polls",
            icon: <BarChart3 aria-hidden="true" />,
            content: (
              <>
                <LivePollsPanel eventId={event.id} initial={polls} />
              </>
            ),
          },
          {
            id: "teams",
            label: "Teams",
            icon: <Swords aria-hidden="true" />,
            content: (
              <>
                <TeamsPanel eventId={event.id} eventTitle={event.title} initial={teams} isOwner={isOwner} />
              </>
            ),
          },
          {
            id: "questions",
            label: "Questions",
            icon: <MessageCircleQuestion aria-hidden="true" />,
            content: (
              <>
                <LiveQuestionsPanel eventId={event.id} initial={questions} />
              </>
            ),
          },
          {
            id: "attendance",
            label: "Attendance",
            icon: <Users aria-hidden="true" />,
            count: attendees.length,
            content: (
              <>
                {/* Attendance. The tables here are focusable, so the keyboard can
                    scroll them when they're wider than the screen (phones). */}
                <section>
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                    {/* Focus comes here after a check-in is removed (its button is gone). */}
                    <h2 id="attendance-heading" tabIndex={-1} className="flex items-center gap-2.5 text-xl text-fg">
                      <Users aria-hidden="true" className="size-6 text-maize" />
                      Attendance
                      <span className="rounded-md bg-maize px-2 py-0.5 text-sm font-bold text-navy tabular-nums">{attendees.length}</span>
                    </h2>
                    <div className="flex flex-wrap gap-2">
                    <Link href="/officer/analytics" className={button({ variant: "ghost", size: "sm" })}>
                      <ChartNoAxesColumn aria-hidden="true" />
                      Analytics
                    </Link>
                    <a href={`/officer/events/${event.id}/attendance.csv`} className={button({ variant: "secondary", size: "sm" })} download>
                      <Download aria-hidden="true" />
                      Export CSV
                    </a>
                    </div>
                  </div>
                  {isOwner && (
                    <div className="mb-3">
                      <AddAttendee eventId={event.id} eventTitle={event.title} />
                    </div>
                  )}
                  {attendees.length === 0 ? (
                    <div className={card}>
                      <EmptyState title="Nobody has checked in yet">Open check-in and put the QR on the projector with the Remote.</EmptyState>
                    </div>
                  ) : (
                    <>
                    {/* Phones: a card row each, so Here / Left and Remove are always on screen. */}
                    <ul aria-label="Attendance" className={`${card} divide-y divide-line/40 md:hidden`}>
                      {attendees.map((a) => {
                        const name = a.profiles ? officerName(a.profiles) : "this member";
                        return (
                          <li key={a.user_id} className="px-4 py-2.5">
                            <div className="flex items-center gap-3">
                              <Avatar name={a.profiles?.full_name || a.profiles?.uniqname || "?"} src={a.avatar} size="sm" />
                              <div className="min-w-0 flex-1">
                                <p className="font-semibold break-words text-fg">{a.profiles ? name : "—"}</p>
                                <p className="text-sm break-words text-fg-2">
                                  {a.profiles?.uniqname} · {a.is_manual ? formatDateTime(a.checked_in_at) : formatTime(a.checked_in_at)}
                                </p>
                              </div>
                              <PresenceButtons userId={a.user_id} name={name} />
                            </div>
                            {(a.is_manual || isOwner) && (
                              <div className="mt-1 flex min-h-11 items-center justify-between gap-3 pl-11">
                                <span className="text-xs font-semibold text-fg-2">{a.is_manual && "Added manually"}</span>
                                {isOwner && <RemoveAttendee eventId={event.id} attendee={a} name={name} />}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                    <div role="region" aria-label="Attendance table" tabIndex={0} className={`${card} relative overflow-x-auto max-md:hidden`}>
                      <table className="w-full text-left text-sm">
                        <thead className="border-b border-line/60 bg-bg-2/60">
                          <tr>
                            <th scope="col" className={th}>Name</th>
                            {/* Beside the name, so a phone shows both. */}
                            <th scope="col" className={th}>Still here?</th>
                            <th scope="col" className={th}>Uniqname</th>
                            {/* Only when there's room, so the Remove button is never cut off. */}
                            <th scope="col" className={`${th} hidden xl:table-cell`}>Roblox</th>
                            <th scope="col" className={th}>Time</th>
                            <th scope="col" className={th}><span className="sr-only">Actions</span></th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line/40">
                          {attendees.map((a) => (
                            <tr key={a.user_id} className="hover:bg-white/[0.02]">
                              <td className="px-4 py-3 font-semibold text-fg">
                                <span className="flex items-center gap-2.5">
                                  <Avatar name={a.profiles?.full_name || a.profiles?.uniqname || "?"} src={a.avatar} size="sm" />
                                  <span className="min-w-0">
                                    {a.profiles ? officerName(a.profiles) : "—"}
                                    {a.is_manual && (
                                      <span className="ml-2 inline-block rounded-md bg-elevated px-1.5 py-0.5 align-middle text-xs font-semibold text-fg-2">
                                        Added manually
                                      </span>
                                    )}
                                  </span>
                                </span>
                              </td>
                              <td className="px-4 py-2">
                                <PresenceButtons userId={a.user_id} name={a.profiles ? officerName(a.profiles) : "this member"} />
                              </td>
                              <td className="px-4 py-3 text-fg-2">{a.profiles?.uniqname}</td>
                              <td className="hidden px-4 py-3 text-fg-2 xl:table-cell">{a.profiles?.roblox_username ?? ""}</td>
                              {/* A manual entry's time is when it was added, maybe days later. */}
                              <td className="px-4 py-3 whitespace-nowrap text-fg-2">
                                {a.is_manual ? formatDateTime(a.checked_in_at) : formatTime(a.checked_in_at)}
                              </td>
                              <td className="px-4 py-2 text-right">
                                {isOwner && <RemoveAttendee eventId={event.id} attendee={a} name={a.profiles ? officerName(a.profiles) : "this member"} />}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    </>
                  )}
                  {auditLog.length > 0 && <ActivityLog rows={auditLog} />}
                </section>

                {/* RSVPs (officers only; never shown publicly) */}
                <section>
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                    <h2 className="flex items-center gap-2.5 text-xl text-fg">
                      <Hand aria-hidden="true" className="size-6 text-maize" />
                      RSVPs
                      <span className="rounded-md bg-elevated px-2 py-0.5 text-sm font-bold text-fg tabular-nums">
                        {rsvps.length}
                        {event.capacity ? ` / ${event.capacity}` : ""}
                      </span>
                    </h2>
                    <p className="text-sm text-fg-3">Members who tapped “I’m going”. Only officers see this.</p>
                  </div>
                  {rsvps.length === 0 ? (
                    <div className={card}>
                      <EmptyState title="No RSVPs yet">Members can tap “I’m going” on the event page until it ends.</EmptyState>
                    </div>
                  ) : (
                    <div role="region" aria-label="RSVP table" tabIndex={0} className={`${card} relative overflow-x-auto`}>
                      <table className="w-full text-left text-sm">
                        <thead className="border-b border-line/60 bg-bg-2/60">
                          <tr>
                            <th scope="col" className={th}>Name</th>
                            <th scope="col" className={th}>Uniqname</th>
                            <th scope="col" className={`${th} hidden sm:table-cell`}>RSVP’d</th>
                            <th scope="col" className={th}>Checked in</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line/40">
                          {rsvps.map((r) => (
                            <tr key={r.user_id} className="hover:bg-white/[0.02]">
                              <td className="px-4 py-3 font-semibold text-fg">
                                <span className="flex items-center gap-2.5">
                                  <Avatar name={r.profiles?.full_name || r.profiles?.uniqname || "?"} src={r.avatar} size="sm" />
                                  {r.profiles ? officerName(r.profiles) : "—"}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-fg-2">{r.profiles?.uniqname}</td>
                              <td className="hidden px-4 py-3 whitespace-nowrap text-fg-2 sm:table-cell">{formatDate(r.created_at)}</td>
                              <td className="px-4 py-3 text-fg-2">
                                {checkedIn.has(r.user_id) ? (
                                  <span className="inline-flex items-center gap-1 font-semibold text-ok">
                                    <Check aria-hidden="true" className="size-4" /> Yes
                                  </span>
                                ) : (
                                  <span className="text-fg-3">Not yet</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

              </>
            ),
          },
          {
            id: "details",
            label: "Details",
            icon: <CalendarCog aria-hidden="true" />,
            content: (
              <>
                {saved && <Alert tone="success" title="Saved!" />}
                {/* Edit */}
                <section>
                  <h2 className="mb-3 text-xl text-fg">Edit details</h2>
                  <EventForm
                    defaults={{
                      id: event.id,
                      version: eventVersion(event),
                      title: event.title,
                      location: event.location,
                      description: event.description,
                      starts_at: toClubInputValue(event.starts_at),
                      ends_at: toClubInputValue(event.ends_at),
                      category: event.category,
                      capacity: event.capacity,
                      flyer: flyerOf(event),
                      cover: uploadedCoverOf(event),
                      recapUrl: event.recap_url,
                    }}
                  />
                </section>

                <EventStateSection event={event} hasRecords={attendees.length > 0 || raffleWheels.some((w) => w.raffle_draws.some((d) => d.status === "won"))} />
              </>
            ),
          },
        ]}
      />
      </PresenceProvider>
    </div>
  );
}

/** Owner only: takes a manual entry off, or (with a reason) a real check-in. */
function RemoveAttendee({ eventId, attendee, name }: { eventId: string; attendee: AttendeeRow; name: string }) {
  if (!attendee.is_manual) return <RemoveCheckin eventId={eventId} userId={attendee.user_id} name={name} />;
  return (
    <ActionButton action={ownerRemoveAttendance.bind(null, eventId, attendee.user_id)} confirmText={`Remove the manual entry for ${name}?`}>
      Remove<span className="sr-only"> {name}</span>
    </ActionButton>
  );
}

/** Cancel, archive, restore; delete only when nobody attended (the database refuses otherwise). */
function EventStateSection({ event, hasRecords }: { event: OfficerEvent; hasRecords: boolean }) {
  const secondary = button({ variant: "secondary", size: "sm" });
  const ended = hasPassed(event.ends_at);
  return (
    <section className="rounded-2xl border border-bad/40 bg-bad/[0.06] p-5">
      <h2 className="text-xl text-fg">Cancel, archive or delete</h2>
      <ul className="mt-2 mb-4 list-disc space-y-1 pl-5 text-sm text-fg-2">
        <li>Cancel: stays on the site, marked “Cancelled”. No RSVPs or check-in. Members aren&apos;t notified.</li>
        <li>Archive: hidden from the site. Its attendance still counts, and members who came still see it on their profile.</li>
        <li>
          {hasRecords
            ? "This event can't be deleted, because it has attendance or raffle wins."
            : "Delete: only for an event nobody attended. This can't be undone."}
        </li>
      </ul>
      <div className="flex flex-wrap gap-3">
        {event.state !== "active" && (
          <ActionButton action={setEventState.bind(null, event.id, "active")} className={secondary}>
            Restore event
          </ActionButton>
        )}
        {event.state === "active" && !ended && (
          <ActionButton
            action={setEventState.bind(null, event.id, "cancelled")}
            confirmText={`Cancel "${event.title}"? It stays on the site, marked Cancelled, and check-in closes.`}
            className={secondary}
          >
            Cancel event
          </ActionButton>
        )}
        {event.state !== "archived" && (
          <ActionButton
            action={setEventState.bind(null, event.id, "archived")}
            confirmText={`Archive "${event.title}"? It's hidden from the site. Its attendance is kept.`}
            className={secondary}
          >
            Archive event
          </ActionButton>
        )}
        {!hasRecords && (
          <ActionButton
            action={deleteEvent.bind(null, event.id)}
            confirmText={`Delete "${event.title}"? This can't be undone.`}
            className={button({ variant: "danger", size: "sm" })}
          >
            <Trash2 aria-hidden="true" />
            Delete event
          </ActionButton>
        )}
      </div>
    </section>
  );
}
