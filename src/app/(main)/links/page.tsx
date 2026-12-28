import { HandHeart, UsersRound } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { FaqList } from "@/components/content/SiteContent";
import { pageMetadata } from "@/lib/metadata";
import { CalendarButton, ClubLinkButtons, MailingListButton } from "@/components/ui/ClubLinkButtons";
import { PageHeader } from "@/components/ui/Primitives";
import { button, container } from "@/components/ui/styles";
import { getCommunityLinks, getInvolved, getJoinContent } from "@/lib/site-content-data";

export const metadata: Metadata = pageMetadata({
  title: "Links",
  description: "Instagram, TikTok, GroupMe, Discord, our Roblox group and more: everywhere Roblox at UM hangs out.",
  path: "/links",
});

// Linked from our Instagram bio: the links come first; the FAQ (officer-edited) is under them.
export default async function LinksPage() {
  const [links, { faq }, involved] = await Promise.all([getCommunityLinks(), getJoinContent(), getInvolved()]);
  return (
    <div className={`${container} max-w-xl! pt-10`}>
      <PageHeader label="Find us" title="Links" description="Everywhere Roblox at UM hangs out." />
      <ClubLinkButtons links={links} withBlurb withEmail />
      <div className="mt-6 flex flex-col gap-3 sm:flex-row">
        <MailingListButton full />
        <CalendarButton full />
      </div>
      {faq.length > 0 && (
        <section aria-labelledby="faq" className="mt-12">
          <h2 id="faq" className="text-2xl text-fg">Questions</h2>
          <FaqList items={faq} />
        </section>
      )}
      <p className="mt-6 flex flex-wrap justify-center gap-3">
        {involved.open && (
          <Link href="/get-involved" className={button({ variant: "secondary" })}>
            <HandHeart aria-hidden="true" />
            Help run the club
          </Link>
        )}
        <Link href="/about#founders" className={button({ variant: "secondary" })}>
          <UsersRound aria-hidden="true" />
          Meet the founders
        </Link>
      </p>
    </div>
  );
}
