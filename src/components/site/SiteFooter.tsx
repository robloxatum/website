import Link from "next/link";
import { Wordmark } from "@/components/Logo";
import { ClubLinkIcons } from "@/components/ui/ClubLinkButtons";
import { container } from "@/components/ui/styles";
import { getCommunityLinks } from "@/lib/site-content-data";

const columns = [
  {
    title: "Explore",
    links: [
      { href: "/events", label: "Events" },
      { href: "/join", label: "Join" },
      { href: "/checkin", label: "Check in" },
    ],
  },
  {
    title: "Club",
    links: [
      { href: "/about", label: "About" },
      { href: "/links", label: "Links & contact" },
      { href: "/privacy", label: "Privacy" },
      { href: "/terms", label: "Terms" },
    ],
  },
];

export function SiteFooter() {
  return (
    <footer className="mt-12 sm:mt-20 border-t border-line/60 bg-bg-2 pb-tab-bar md:pb-0">
      <div className={`${container} py-4 sm:grid sm:grid-cols-[1fr_auto_auto] sm:gap-16 sm:py-10`}>
        <div className="space-y-3 max-sm:mb-2">
          <Wordmark tone="white" className="hidden h-6 w-auto sm:block" />
          <p className="hidden text-sm font-semibold tracking-[0.18em] text-maize uppercase sm:block">Build · Create · Connect</p>
          <p className="hidden max-w-sm text-sm text-fg-2 sm:block">A student organization at the University of Michigan.</p>
          <div className="sm:pt-2">
            <FooterLinks />
          </div>
        </div>
        {columns.map((col) => (
          <nav key={col.title} aria-label={col.title}>
            {/* Phones: just the links, a row each. */}
            <p className="hidden text-xs font-semibold tracking-[0.18em] text-fg-3 uppercase sm:block">{col.title}</p>
            <ul className="flex flex-wrap gap-x-5 sm:mt-2 sm:block">
              {col.links.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} className="inline-flex min-h-11 items-center text-sm text-fg-2 hover:text-maize">
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="border-t border-line/40">
        <p className={`${container} py-3 text-xs sm:py-5 leading-relaxed text-fg-3`}>
          Roblox at UM is an independent student organization, not officially affiliated with or endorsed by Roblox
          Corporation.
        </p>
      </div>
    </footer>
  );
}

/** Community link icons (officer-edited; cached, see lib/site-content-data). */
async function FooterLinks() {
  return <ClubLinkIcons links={await getCommunityLinks()} />;
}
