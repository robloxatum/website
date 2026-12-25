import { Suspense } from "react";
import { InstallBar } from "@/components/install/InstallBar";
import { LiveQuestions } from "@/components/questions/LiveQuestions";
import { getActiveAnnouncement } from "@/lib/announcements";
import { getEventLists } from "@/lib/events";
import { getMemberNav } from "@/lib/member-nav";
import { AnnouncementBanner } from "./AnnouncementBanner";
import { MobileTabBar, SIGNED_OUT } from "./NavLinks";
import { SiteFooter } from "./SiteFooter";
import { SiteHeader } from "./SiteHeader";
import { SkipLink } from "./SkipLink";

/** Header, footer and the phone tab bar around a public/member page. */
export function SiteChrome({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <SkipLink />
      <SiteHeader />
      <Suspense fallback={null}>
        <Announcement />
      </Suspense>
      <Suspense fallback={null}>
        <MemberInstallBar />
      </Suspense>
      <main id="main" tabIndex={-1} className="flex-1 outline-none">{children}</main>
      <SiteFooter />
      {/* Signed-out tabs until the session is known, so signed-out visitors see no shift. */}
      <Suspense fallback={<MobileTabBar nav={SIGNED_OUT} />}>
        <MemberTabBar />
      </Suspense>
      <Suspense fallback={null}>
        <LiveQuestions />
      </Suspense>
    </div>
  );
}

/** Phone tab bar for this visitor (Join vs Links, Check In vs Play; Check In yellow on event day). */
async function MemberTabBar() {
  const [nav, { upcoming }] = await Promise.all([
    getMemberNav(),
    // Only colours the Check In tab: never worth losing the bar over.
    getEventLists().catch(() => ({ upcoming: [] })),
  ]);
  const checkInWindows = upcoming.map(({ starts_at, ends_at }) => ({ starts_at, ends_at }));
  return <MobileTabBar nav={nav} checkInWindows={checkInWindows} />;
}

/** "Get the app" for members on a phone browser (the bar decides on the phone). */
async function MemberInstallBar() {
  const { member } = await getMemberNav();
  return member ? <InstallBar /> : null;
}

/** Officer-set announcement under the header (cached; see lib/announcements). */
async function Announcement() {
  const announcement = await getActiveAnnouncement();
  return announcement ? <AnnouncementBanner key={announcement.id} announcement={announcement} /> : null;
}
