import { ShieldCheck } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { Wordmark } from "@/components/Logo";
import { button, container } from "@/components/ui/styles";
import { Avatar } from "@/components/ui/Avatar";
import { getProfile } from "@/lib/auth";
import { getMemberNav } from "@/lib/member-nav";
import { callName } from "@/lib/names";
import { headshotFor } from "@/lib/roblox";
import { DesktopNav, HeaderCheckIn, SignedOutActions } from "./NavLinks";

/** `solid`: no see-through, for pages with a second bar stuck right under it. */
export function SiteHeader({ solid = false }: { solid?: boolean }) {
  return (
    // Pads for the status bar in the installed iPhone app (black-translucent), and the notch sideways.
    <header className={`sticky top-0 z-40 border-b border-line/60 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] ${solid ? "bg-bg" : "bg-bg/85 backdrop-blur-md"}`}>
      {/* Tighter between md and lg so the full nav fits at 768px, signed in or out. */}
      <div className={`${container} flex h-16 items-center gap-3 lg:gap-6`}>
        <Link href="/" className="flex min-h-11 shrink-0 items-center rounded-md" aria-label="Roblox at UM home">
          {/* Smaller on phones and tablets, so Sign in + Sign up (and the full nav from md) fit beside it. */}
          <Wordmark tone="white" className="h-5 w-auto sm:h-7 md:max-lg:h-6" />
        </Link>
        {/* Fallbacks are the signed-out header, so nothing shifts for signed-out visitors. */}
        <Suspense fallback={<DesktopNav member={false} />}>
          <MemberDesktopNav />
        </Suspense>
        <div className="ml-auto flex items-center gap-2">
          <Suspense fallback={<SignedOutActions />}>
            <AccountActions />
          </Suspense>
          {/* Phones get Check In / Play in the bottom tab bar instead. */}
          <div className="hidden md:block">
            <Suspense fallback={<HeaderCheckIn events={[]} outline />}>
              <MemberCheckIn />
            </Suspense>
          </div>
        </div>
      </div>
    </header>
  );
}

/** Members don't get "Join" in the nav. */
async function MemberDesktopNav() {
  const { member } = await getMemberNav();
  return <DesktopNav member={member} />;
}

/** Check In, or Play while checked in to a live event. Signed out: outline, so Sign up is the one yellow button. */
async function MemberCheckIn() {
  const { member, checkedIn } = await getMemberNav();
  return <HeaderCheckIn events={checkedIn} outline={!member} />;
}

async function AccountActions() {
  const profile = await getProfile();
  if (!profile) return <SignedOutActions />;
  const name = callName(profile);
  // Cached about an hour; null (initial-letter icon) if Roblox is unavailable.
  const avatar = await headshotFor(profile);
  return (
    <>
      {profile.is_officer && (
        <Link
          href="/officer"
          title="Officer portal"
          className={button({ variant: "secondary", size: "sm", className: "border-maize/50 max-lg:min-w-11 max-lg:px-0" })}
        >
          <ShieldCheck aria-hidden="true" className="text-maize" />
          {/* Icon-only below lg (still named for screen readers). */}
          <span className="max-lg:sr-only">Officer</span>
        </Link>
      )}
      <Link
        href="/profile"
        title="Your profile"
        aria-label={`Your profile (${name})`}
        className="group shrink-0 rounded-full"
      >
        <Avatar
          name={name}
          src={avatar}
          className="transition-colors duration-150 group-hover:border-maize"
        />
      </Link>
    </>
  );
}
