import type { Metadata } from "next";
import { Suspense } from "react";
import { OfficerBottomNav, OfficerSidebar } from "@/components/officer/OfficerNav";
import { SiteHeader } from "@/components/site/SiteHeader";
import { SkipLink } from "@/components/site/SkipLink";
import { container } from "@/components/ui/styles";
import { getProfile } from "@/lib/auth";

/** Officers only: keep the portal out of search results. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

/** The officer tabs, for officers: a member who ends up here only gets "Officers only". */
async function ForOfficers({ children }: { children: React.ReactNode }) {
  return (await getProfile())?.is_officer ? children : null;
}

/** The owner's has the activity log too. */
async function Nav({ Of }: { Of: typeof OfficerSidebar }) {
  return <Of owner={(await getProfile())?.is_owner ?? false} />;
}

/** Officer portal: sidebar on desktop, bottom nav on phones. Each page checks officer status. */
export default function OfficerLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <SkipLink />
      <SiteHeader solid />
      <div className={`${container} max-w-7xl! flex-1 lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-10`}>
        <div className="hidden pt-10 lg:block">
          <Suspense fallback={null}>
            <ForOfficers>
              <Nav Of={OfficerSidebar} />
            </ForOfficers>
          </Suspense>
        </div>
        <main id="main" tabIndex={-1} className="min-w-0 outline-none pt-6 pb-tab-bar lg:pt-10 lg:pb-16">
          {children}
        </main>
      </div>
      <Suspense fallback={null}>
        <ForOfficers>
          <Nav Of={OfficerBottomNav} />
        </ForOfficers>
      </Suspense>
    </div>
  );
}
