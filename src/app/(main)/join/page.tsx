import { ArrowRight, CalendarDays, CircleCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { JoinBanner } from "@/components/art/Art";
import { CubeCluster } from "@/components/art/Cubes";
import { JoinWhatWeDo } from "@/components/content/SiteContent";
import { GoogleButton } from "@/components/GoogleButton";
import { InAppBrowserSteps } from "@/components/InAppBrowserNotice";
import { BrandIcon } from "@/components/Logo";
import { ClubLinkButtons } from "@/components/ui/ClubLinkButtons";
import { NextEventRow } from "@/components/ui/EventCards";
import { YoureIn } from "@/components/join/YoureIn";
import { card, container } from "@/components/ui/styles";
import { art } from "@/content/art";
import { pitch } from "@/content/join";
import { getProfile } from "@/lib/auth";
import { getEventLists } from "@/lib/events";
import { linkPlatform } from "@/lib/site-content";
import { getCommunityLinks, getJoinContent } from "@/lib/site-content-data";

export const metadata: Metadata = {
  title: "Join",
  description: `${pitch} Free, and no experience needed.`,
  alternates: { canonical: "/join" },
  openGraph: { type: "website", siteName: "Roblox at UM", url: "/join", title: "Join Roblox at UM", description: `${pitch} Free, and no experience needed.` },
  twitter: { card: "summary_large_image", title: "Join Roblox at UM", description: `${pitch} Free, and no experience needed.` },
};

// ?src=<label> (from flyer QR codes) is read in the browser, by analytics and RememberJoinSource; the page ignores it.
export default function JoinPage() {
  // Most visitors are signed out (they just scanned a flyer), so the landing
  // itself is the loading state: it's in the first HTML, and nothing moves when
  // the session check finishes. Members then get "You're in" instead.
  return (
    <Suspense fallback={<JoinLanding />}>
      <JoinOrWelcome />
    </Suspense>
  );
}

/** Members who are already signed up get the "You're in" screen; everyone else the Join page. */
async function JoinOrWelcome() {
  const profile = await getProfile();
  if (profile?.onboarded_at) {
    return (
      <div className={`${container} max-w-xl! pt-10`}>
        <YoureIn profile={profile} />
      </div>
    );
  }
  return <JoinLanding />;
}

async function JoinLanding() {
  const [links, { whatWeDo }] = await Promise.all([getCommunityLinks(), getJoinContent()]);
  const chats = links.filter((l) => ["groupme", "discord"].includes(linkPlatform(l.url) ?? ""));
  return (
    <div className={`${container} max-w-2xl! pt-4 sm:pt-10`}>
      {/* Short: who we are, what we do, the next event, join. */}
      <JoinBanner className="mb-5" />
      <section className="relative">
        {!art.joinHero && (
          <CubeCluster
            className="pointer-events-none absolute -top-2 right-0 h-20 opacity-80 sm:h-28"
            viewBox="0 0 120 100"
            cubes={[
              { x: 80, y: 8, s: 26, tone: "maize", float: "a" },
              { x: 40, y: 40, s: 20, tone: "blue", float: "b" },
              { x: 100, y: 56, s: 14, tone: "sky", float: "c" },
            ]}
          />
        )}
        <BrandIcon className="size-10 sm:size-14" alt="" />
        <h1 className="mt-3 text-3xl leading-tight text-fg sm:text-4xl">
          Join <span className="text-maize">Roblox at UM</span>
        </h1>
        <p className="mt-2 text-base leading-relaxed text-fg-2 sm:text-lg">{pitch}</p>
        <p className="mt-1 text-base font-semibold text-fg sm:text-lg">No experience needed.</p>
        <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm font-semibold text-fg">
          <span className="inline-flex items-center gap-1.5"><CircleCheck aria-hidden="true" className="size-4 text-ok" />Free</span>
          <span className="inline-flex items-center gap-1.5"><CircleCheck aria-hidden="true" className="size-4 text-ok" />All U-M students</span>
        </p>
      </section>

      {whatWeDo.length > 0 && (
        <section aria-labelledby="what" className="mt-4 sm:mt-5">
          <h2 id="what" className="sr-only">What we do</h2>
          <JoinWhatWeDo items={whatWeDo} />
        </section>
      )}

      <div className="mt-4 sm:mt-5">
        <Suspense fallback={<div className={`h-[82px] ${card}`} />}>
          <NextEvent />
        </Suspense>
      </div>

      <section aria-label="Join actions" className="mt-4 space-y-3 sm:mt-5">
        <SignUp />
        {chats.length > 0 && <ClubLinkButtons links={chats} />}
      </section>

      {/* Everything else (other links, questions, the founders) is on Links. */}
      <p className="mt-4 text-center">
        <Link href="/links" className="inline-flex min-h-11 items-center gap-1 font-semibold text-maize hover:underline">
          More links and questions <ArrowRight aria-hidden="true" className="size-4" />
        </Link>
      </p>
    </div>
  );
}

async function NextEvent() {
  const { upcoming } = await getEventLists();
  const next = upcoming[0];
  if (!next) {
    return (
      <p className={`${card} flex items-center gap-3 p-4 text-sm text-fg-2`}>
        <CalendarDays aria-hidden="true" className="size-5 shrink-0 text-maize" />
        Our next event will be announced soon. Join the GroupMe or Discord to hear first.
      </p>
    );
  }
  return <NextEventRow event={next} />;
}

function SignUp() {
  return (
    <div>
      {/* Inside Instagram, TikTok, ...: how to get to a browser that can sign in, where the button would be. */}
      <InAppBrowserSteps compact />
      <GoogleButton next="/join/done" label="Join with umich" hideInApp />
      <p className="mt-2 text-center text-sm text-fg-2">After that, RSVP and check-in take one tap.</p>
      <p className="mt-1 text-center text-sm text-fg-2">
        Already a member?{" "}
        <Link href="/login" className="inline-flex min-h-11 items-center font-semibold text-maize hover:underline">
          Sign in
        </Link>
      </p>
    </div>
  );
}
