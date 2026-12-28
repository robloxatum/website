import { ArrowRight, HandHeart, Users } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AboutStory, type FounderCardData, FoundersGrid, Timeline } from "@/components/content/About";
import { ScrollToHash } from "@/components/content/ScrollToHash";
import { SectionLabel, Skeleton } from "@/components/ui/Primitives";
import { button, card, container } from "@/components/ui/styles";
import { pageMetadata } from "@/lib/metadata";
import { fullAvatarsFor } from "@/lib/roblox";
import { getAboutContent, getInvolved } from "@/lib/site-content-data";
import { type Founder, FOUNDERS, isLinkedInProfileUrl } from "@/content/founders";
import { TEAM } from "@/content/team";

export const metadata: Metadata = pageMetadata({
  title: "Our story",
  description: "How Roblox at UM started, what we've done since, and the people who founded it.",
  path: "/about",
});

export default function AboutPage() {
  return (
    <div className={`${container} max-w-4xl! pt-10`}>
      <SectionLabel className="mb-3">About</SectionLabel>
      <h1 className="text-3xl leading-tight text-fg sm:text-4xl lg:text-5xl">Our story</h1>
      <Suspense fallback={<Skeleton className="mt-6 h-[36rem]" />}>
        <AboutContent />
      </Suspense>
    </div>
  );
}

async function AboutContent() {
  const [{ story, timeline }, involved] = await Promise.all([getAboutContent(), getInvolved()]);
  return (
    <>
      {story && (
        <div className="mt-6">
          <AboutStory story={story} />
        </div>
      )}

      {timeline.length > 0 && (
        <section aria-labelledby="timeline" className="mt-14">
          <SectionLabel>Milestones</SectionLabel>
          <h2 id="timeline" className="mt-2 text-2xl text-fg">
            How we got here
          </h2>
          <Timeline items={timeline} />
        </section>
      )}

      <section aria-labelledby="founders" id="team" className="mt-14 scroll-mt-24">
        <SectionLabel>The team</SectionLabel>
        <h2 id="founders" className="mt-2 scroll-mt-24 text-2xl text-fg">
          Founders
        </h2>
        {FOUNDERS.length ? (
          // Names and roles straight away; avatars stream in (never wait on Roblox).
          <Suspense fallback={<FoundersGrid people={personCards(FOUNDERS, null)} />}>
            <PeopleWithAvatars people={FOUNDERS} />
          </Suspense>
        ) : (
          <div className={`${card} mt-6 flex items-center gap-4 p-5`}>
            <Users aria-hidden="true" className="size-8 shrink-0 text-maize" />
            <p className="text-fg-2">Founder profiles are coming soon.</p>
          </div>
        )}
      </section>

      {TEAM.length > 0 && (
        <section aria-labelledby="club-team" className="mt-14">
          <h2 id="club-team" className="text-2xl text-fg">
            Team
          </h2>
          <Suspense fallback={<FoundersGrid people={personCards(TEAM, null)} />}>
            <PeopleWithAvatars people={TEAM} />
          </Suspense>
        </section>
      )}

      <ScrollToHash />

      <div className="mt-14 flex flex-col items-center gap-3 text-center">
        <p className="text-fg-2">Want to be part of the next chapter?</p>
        <div className="flex flex-wrap justify-center gap-3">
          <Link href="/join" className={button()}>
            Join
            <ArrowRight aria-hidden="true" />
          </Link>
          {involved.open && (
            <Link href="/get-involved" className={button({ variant: "secondary" })}>
              <HandHeart aria-hidden="true" />
              Help run the club
            </Link>
          )}
        </div>
      </div>
    </>
  );
}

/**
 * What the browser gets for each person: name, role, one-liner and avatar
 * URL. Never the Roblox username (it's only used on the server, below).
 */
function personCards(people: readonly Founder[], avatars: (string | null)[] | null): FounderCardData[] {
  // Never the Roblox username: it stays on the server.
  return people.map((f, i) => ({
    name: f.name,
    role: f.role,
    blurb: f.oneLiner ?? "",
    avatar: avatars?.[i] ?? null,
    linkedin: isLinkedInProfileUrl(f.linkedin) ? f.linkedin : null,
  }));
}

/** Full-body avatars looked up from the usernames (cached about an hour; initials if Roblox fails). */
async function PeopleWithAvatars({ people }: { people: readonly Founder[] }) {
  const avatars = await fullAvatarsFor(people.map((f) => ({ roblox_username: f.robloxUsername })));
  return <FoundersGrid people={personCards(people, avatars)} />;
}
