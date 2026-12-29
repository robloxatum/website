import { CalendarDays, Gamepad2, LogIn, QrCode } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { JoinGamePanel } from "@/components/events/JoinGame";
import { PresenceCards } from "@/components/presence/PresenceCard";
import { MyWins } from "@/components/raffle/WinCard";
import { WaitingCards } from "@/components/questions/WaitingCards";
import { EventTeam } from "@/components/teams/EventTeam";
import { HideWhenOnTeam } from "@/components/teams/HideWhenOnTeam";
import { MyTeams } from "@/components/teams/MyTeams";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { Skeleton } from "@/components/ui/Primitives";
import { button, card, container } from "@/components/ui/styles";
import { getProfile, getUser } from "@/lib/auth";
import { getMyTeams } from "@/lib/my-teams";
import { createClient } from "@/lib/supabase/server";
import { formatTime } from "@/lib/time";
import type { EventState } from "@/lib/types";

export const metadata: Metadata = {
  title: "Play",
  description: "Join the game at a Roblox at UM event you're checked in to.",
};

/**
 * Short link shown on the projector ("On your laptop: <site>/play"): the Join
 * button for the event you're checked in to right now, live-updating.
 */
export default function PlayPage() {
  return (
    <div className={`${container} max-w-md! pt-10`}>
      {/* Just the page's name: what's below says whether the event is on, over, or you've left. */}
      <h1 className="flex items-center gap-3 text-4xl text-fg">
        <Gamepad2 aria-hidden="true" className="size-9 text-maize" />
        Play
      </h1>
      <div className="mt-6">
        <MyWins />
        <Suspense>
          <MyTeams className="mb-4" />
        </Suspense>
        <Suspense fallback={<Skeleton className="h-48" />}>
          <PlayContent />
        </Suspense>
        <WaitingCards />
        <PresenceCards />
      </div>
    </div>
  );
}

type CheckedInEvent = { events: { id: string; title: string; starts_at: string; ends_at: string; state: EventState } | null };

/** After an event ends (or is cancelled), Play says so for this long. */
const RECENT_MS = 12 * 60 * 60 * 1000;

async function PlayContent() {
  const profile = await getProfile(); // request-time (reads the session)
  if (!profile && (await signInUnknown())) return <LoadFailed />;
  if (!profile) {
    return (
      <NeedCheckin
        body="Sign in with your umich.edu account and check in at the event. The Join button shows up here once you're checked in."
        action={
          <Link href="/login?next=/play" className={button({ size: "lg", full: true })}>
            <LogIn aria-hidden="true" />
            Sign in
          </Link>
        }
      />
    );
  }

  // Events this member is checked in to that haven't ended, or only just (their own rows; RLS).
  // And the events where they're on a team: there the team card (with the
  // team's own server link) replaces the event's Game servers card.
  const supabase = await createClient();
  const { now, since } = recently();
  const [{ data, error }, teams] = await Promise.all([
    supabase
      .from("attendance")
      .select("events!inner(id, title, starts_at, ends_at, state)")
      .eq("user_id", profile.id)
      .gt("events.ends_at", since)
      .returns<CheckedInEvent[]>(),
    getMyTeams(),
  ]);
  // Never "You need to check in" to someone who has: that's only true if it was read.
  if (error) {
    console.error("Failed to load Play", error.message);
    return <LoadFailed />;
  }
  const onTeam = new Set((teams ?? []).filter((t) => t.team_id).map((t) => t.event_id));
  const recent = (data ?? [])
    .map((r) => r.events)
    .filter((e): e is NonNullable<CheckedInEvent["events"]> => !!e)
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const events = recent.filter((e) => e.state === "active" && new Date(e.ends_at).getTime() > now);

  // Nothing on now: the latest one they were at that ended or was cancelled.
  const last = recent.filter((e) => e.state !== "archived" && new Date(e.starts_at).getTime() <= now).at(-1);
  if (events.length === 0 && last) {
    return (
      <NeedCheckin
        title={last.state === "cancelled" ? "This event was cancelled" : "This event has ended"}
        body={last.state === "cancelled" ? `${last.title} was cancelled. Ask an officer if you have questions.` : `Thanks for coming to ${last.title}!`}
        action={
          <>
            <Link href="/events" className={button({ size: "lg", full: true })}>
              <CalendarDays aria-hidden="true" />
              See upcoming events
            </Link>
            <Link href="/checkin" className={button({ variant: "secondary", full: true })}>
              <QrCode aria-hidden="true" />
              Check in to another event
            </Link>
          </>
        }
      />
    );
  }

  if (events.length === 0) {
    return (
      <NeedCheckin
        body="You need to check in to the event first. Scan the QR code on the screen, or enter the code at /checkin, then come back here."
        action={
          <Link href="/checkin" className={button({ size: "lg", full: true })}>
            <QrCode aria-hidden="true" />
            Check in
          </Link>
        }
      />
    );
  }

  return (
    <>
    <ul className="space-y-4">
      {events.map((e) => (
        <li key={e.id} className="space-y-4">
          <HideWhenOnTeam eventId={e.id} initiallyOnTeam={onTeam.has(e.id)}>
            <div className={`${card} space-y-4 p-5`} data-testid="event-servers">
              <div>
                <p className="font-display text-xl font-bold text-fg">{e.title}</p>
                <p className="text-sm text-fg-2">
                  {formatTime(e.starts_at)} – {formatTime(e.ends_at)}
                </p>
              </div>
              <JoinGamePanel eventId={e.id} startsAt={e.starts_at} endsAt={e.ends_at} ended={<p className="font-semibold text-fg-2">This event has ended. Thanks for coming!</p>} />
            </div>
          </HideWhenOnTeam>
          {/* People who came late pick a team here. */}
          <EventTeam eventId={e.id} pickerOnly />
        </li>
      ))}
    </ul>
    {/* A full page load, so it works when this page's scripts didn't. */}
    <p className="mt-4 text-center text-sm text-fg-2">
      <a href="/vote" className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-fg">
        Poll not showing up? Vote here
      </a>
    </p>
    </>
  );
}

/** No profile, but not because they're signed out: it couldn't be read. */
async function signInUnknown() {
  const user = await getUser();
  if (!user) return false;
  const { error } = await (await createClient()).from("profiles").select("id").eq("id", user.id).maybeSingle();
  return !!error;
}

/** The clock, read once per request. */
function recently() {
  const now = Date.now();
  return { now, since: new Date(now - RECENT_MS).toISOString() };
}

function NeedCheckin({ title, body, action }: { title?: string; body: string; action: React.ReactNode }) {
  return (
    <div className={`${card} space-y-5 p-5 sm:p-6`}>
      {title && <h2 className="text-2xl text-fg">{title}</h2>}
      <p className="text-lg text-fg-2">{body}</p>
      {action}
    </div>
  );
}
