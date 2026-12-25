import { ArrowRight, CalendarDays, Gamepad2, QrCode, Users } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { EventCover, HeroScene, Mascot } from "@/components/art/Art";
import { CubeCluster } from "@/components/art/Cubes";
import { FoundersWithAvatars } from "@/components/content/Founders";
import { FeaturedPanel, HomeWhatWeDo } from "@/components/content/SiteContent";
import { RsvpToggle } from "@/components/events/RsvpToggle";
import { TaglineWordmark } from "@/components/Logo";
import { EmptyState, Panel } from "@/components/ui/Blocks";
import { MailingListButton } from "@/components/ui/ClubLinkButtons";
import { EventCard, EventMeta, NextEventRow } from "@/components/ui/EventCards";
import { SectionLabel } from "@/components/ui/Primitives";
import { button, card, container } from "@/components/ui/styles";
import { art } from "@/content/art";
import { pitch } from "@/content/join";
import { getProfile } from "@/lib/auth";
import { isCheckInTime } from "@/lib/event-day";
import { eventStatus, getEventLists } from "@/lib/events";
import { flyerOf, flyerUrl } from "@/lib/flyers";
import { getMemberNav } from "@/lib/member-nav";
import { callName } from "@/lib/names";
import { getFeaturedPanel, getJoinContent } from "@/lib/site-content-data";
import type { ListedEvent } from "@/lib/types";

export default function HomePage() {
  return (
    <>
      {/* Hero */}
      <section className="relative isolate overflow-hidden">
        {/* Glow behind the vector fallback only; a hero image blends straight into the page navy. */}
        {!art.hero && (
          <div className="absolute inset-0 -z-10 hidden lg:block bg-[radial-gradient(ellipse_at_top_right,#123a5f_0%,transparent_60%),radial-gradient(ellipse_at_bottom_left,#0b2742_0%,transparent_55%)]" />
        )}
        <HeroScene className="-z-10" />
        <div className={`${container} pt-12 pb-40 sm:pt-20 sm:pb-44 lg:pt-28 lg:pb-36`}>
          <div className="relative max-w-xl">
            <SectionLabel>University of Michigan</SectionLabel>
            <h1 className="mt-5">
              <TaglineWordmark preload className="h-auto w-full max-w-[min(100%,540px)]" />
            </h1>
            {/* The visitor's version until the session is known, so nothing shifts for visitors. */}
            <Suspense fallback={<VisitorIntro />}>
              <HeroIntro />
            </Suspense>
          </div>
        </div>
      </section>

      <div className={`${container} space-y-8 sm:space-y-10`}>
        {/* Upcoming events, with the Featured panel beside them when it's on */}
        <UpcomingAndFeatured />

        {/* Join banner */}
        <section className={`relative overflow-hidden ${card} bg-linear-to-r from-[#11365a] via-surface to-[#0d2741]`}>
          <CubeCluster
            className="absolute -top-4 right-2 hidden h-40 opacity-80 sm:block"
            viewBox="0 0 160 160"
            cubes={[
              { x: 110, y: 20, s: 34, tone: "maize", float: "a" },
              { x: 60, y: 70, s: 26, tone: "blue", float: "b" },
              { x: 130, y: 96, s: 20, tone: "sky", float: "c" },
            ]}
          />
          <div className="relative flex flex-col items-center gap-6 p-6 text-center sm:flex-row sm:gap-8 sm:p-8 sm:pl-12 sm:text-left">
            <Mascot className="h-48 shrink-0 sm:h-52" />
            <div className="flex-1">
              <h2 className="text-2xl text-fg sm:text-3xl">
                Build <span className="text-maize">·</span> Create <span className="text-maize">·</span> Connect
              </h2>
              <p className="mt-2 max-w-xl text-fg-2">
                Game nights, hangouts and the occasional game jam. If you like Roblox, you&apos;ll fit right in.
                No experience needed.
              </p>
            </div>
            <Suspense fallback={<JoinLink className="shrink-0" />}>
              <BannerLink />
            </Suspense>
          </div>
        </section>

        {/* What we do */}
        <section aria-labelledby="what-we-do">
          <h2 id="what-we-do" className="sr-only">What we do</h2>
          <WhatWeDo />
        </section>

        {/* Our story: the About page's opening line and the founders */}
        <section aria-labelledby="our-story" className={`${card} p-6 sm:p-8`}>
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:items-center lg:gap-10">
            <div>
              <h2 id="our-story" className="text-2xl text-fg sm:text-3xl">
                Our story
              </h2>
              <p className="mt-3 leading-relaxed text-fg-2">
                Roblox at UM started in October 2025, when a few students who loved playing and building on Roblox
                decided U-M needed a place to do it together.
              </p>
              <Link
                href="/about"
                className="mt-2 inline-flex min-h-11 items-center gap-1 font-semibold text-maize hover:underline"
              >
                Read our story <ArrowRight aria-hidden="true" className="size-4" />
              </Link>
            </div>
            <FoundersWithAvatars compact />
          </div>
        </section>
      </div>
    </>
  );
}

function JoinLink({ className = "" }: { className?: string }) {
  return (
    <Link href="/join" className={button({ size: "lg", className })}>
      <Users aria-hidden="true" />
      Join
    </Link>
  );
}

function EventsLink({ className = "" }: { className?: string }) {
  return (
    <Link href="/events" className={button({ variant: "secondary", size: "lg", className })}>
      <CalendarDays aria-hidden="true" />
      View Events
    </Link>
  );
}

/** Solid backdrop so the scene doesn't show through the outline buttons over it. */
const OVER_SCENE = "bg-bg/85! backdrop-blur-sm";

function VisitorIntro() {
  return (
    <>
      <p className="mt-6 text-lg leading-relaxed text-fg sm:text-xl">{pitch}</p>
      <p className="mt-3 font-semibold text-fg sm:text-lg">Join with umich to RSVP and check in with one tap.</p>
      <div className="mt-8 flex flex-col gap-3 sm:flex-row">
        <JoinLink />
        <EventsLink className={OVER_SCENE} />
      </div>
    </>
  );
}

/** Members: hello, and what's next for them (Play, check in or RSVP) instead of "Join". */
async function HeroIntro() {
  const profile = await getProfile(); // request-time (reads the session)
  if (!profile) return <VisitorIntro />;
  const [{ checkedIn }, { upcoming }] = await Promise.all([getMemberNav(), getEventLists()]);
  const { next, playing, eventDay } = whatsNext(upcoming, checkedIn);
  return (
    <div data-testid="member-hero" className="mt-6">
      <h2 className="text-3xl text-fg sm:text-4xl">Hey {callName(profile)}!</h2>
      {next ? (
        <>
          <div className="mt-4">
            <NextEventRow event={next} />
          </div>
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start">
            {playing ? (
              <Link href="/play" className={button({ size: "lg" })}>
                <Gamepad2 aria-hidden="true" />
                Play
              </Link>
            ) : (
              <>
                {eventDay && (
                  <Link href="/checkin" className={button({ size: "lg" })}>
                    <QrCode aria-hidden="true" />
                    Check in
                  </Link>
                )}
                <RsvpToggle event={next} primary={!eventDay} />
              </>
            )}
          </div>
        </>
      ) : (
        <>
          <p className="mt-3 text-lg text-fg">No event on the calendar yet. We&apos;ll post the next one here.</p>
          <div className="mt-6 flex">
            <EventsLink className={`${OVER_SCENE} max-sm:w-full`} />
          </div>
        </>
      )}
    </div>
  );
}

/** The event a member would act on now: the one they're checked in to, or the next one. Reads the clock (once per request). */
function whatsNext(upcoming: ListedEvent[], checkedIn: { id: string }[]) {
  const ahead = upcoming.filter((e) => eventStatus(e) !== "completed");
  const here = ahead.find((e) => checkedIn.some((c) => c.id === e.id));
  const next = here ?? ahead[0] ?? null;
  return { next: next && { ...next, status: eventStatus(next) }, playing: !!here, eventDay: !!next && isCheckInTime(next) };
}

async function BannerLink() {
  return (await getProfile()) ? <EventsLink className="shrink-0" /> : <JoinLink className="shrink-0" />;
}

/** Nothing scheduled: the last event with its flyer, so Home shows what the club does rather than an empty calendar. */
function LatestEvent({ event }: { event: ListedEvent }) {
  const flyer = flyerOf(event);
  return (
    <div className="grid gap-5 sm:grid-cols-[minmax(0,240px)_minmax(0,1fr)] sm:items-center sm:gap-8">
      {flyer ? (
        <Image
          src={flyerUrl(flyer.path)}
          alt={`Flyer for ${event.title}`}
          width={flyer.width}
          height={flyer.height}
          sizes="240px"
          className="mx-auto max-h-80 w-auto rounded-xl border border-line/60"
        />
      ) : (
        <EventCover category={event.category} cover={event.cover} className="aspect-[2/1] w-full rounded-xl" sizes="(min-width: 640px) 240px, 100vw" />
      )}
      <div>
        <h3 className="text-xl text-fg sm:text-2xl">
          <Link href={`/events/${event.id}`} className="hover:text-maize">
            {event.title}
          </Link>
        </h3>
        <EventMeta event={event} className="mt-2" />
        <p className="mt-4 text-fg-2">That was our latest event. The next one will be announced soon.</p>
        <div className="mt-4">
          <MailingListButton variant="primary" />
        </div>
      </div>
    </div>
  );
}

function UpcomingEvents({ upcoming, beside }: { upcoming: ListedEvent[]; beside: boolean }) {
  if (upcoming.length === 0) {
    return (
      <EmptyState
        title="Ready for the next game night?"
        action={<MailingListButton />}
      >
        New events are announced on our Discord and Instagram. Check back soon.
      </EmptyState>
    );
  }
  // Fill the panel: one event gets a wide card, two share the row, three go up to three columns
  // (from lg on the full width; from xl when the Featured panel takes the right-hand column).
  const shown = upcoming.slice(0, 3);
  const three = beside ? "sm:grid-cols-2 xl:grid-cols-3" : "sm:grid-cols-2 lg:grid-cols-3";
  const cols = shown.length === 1 ? "" : shown.length === 2 ? "sm:grid-cols-2" : three;
  return (
    <ul className={`grid grid-cols-1 gap-4 ${cols}`}>
      {shown.map((event) => (
        <li key={event.id}>
          <EventCard event={event} layout={shown.length === 1 ? "wide" : "card"} alignTitles={shown.length > 1} />
        </li>
      ))}
    </ul>
  );
}

/**
 * Upcoming events, with the officer-set Featured panel beside them when it's on
 * (cached; see lib/site-content-data). Off, the events take the full width.
 */
async function UpcomingAndFeatured() {
  const [featured, { upcoming, past }] = await Promise.all([getFeaturedPanel(), getEventLists()]);
  const latest = upcoming.length === 0 ? past.find((e) => e.state === "active") : undefined;
  const events = (
    <Panel
      title={latest ? "Latest Event" : "Upcoming Events"}
      icon={CalendarDays}
      action={
        <Link href="/events" className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-fg-2 hover:text-maize">
          View all <ArrowRight aria-hidden="true" className="size-4" />
        </Link>
      }
    >
      {latest ? <LatestEvent event={latest} /> : <UpcomingEvents upcoming={upcoming} beside={!!featured} />}
    </Panel>
  );
  if (!featured) return events;
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      {events}
      <FeaturedPanel featured={featured} />
    </div>
  );
}

async function WhatWeDo() {
  const { whatWeDo } = await getJoinContent();
  return whatWeDo.length ? <HomeWhatWeDo items={whatWeDo} /> : null;
}
