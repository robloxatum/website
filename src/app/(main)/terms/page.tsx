import { Gavel, Handshake, Mail, TriangleAlert, Users, type LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/ui/Primitives";
import { card, container } from "@/components/ui/styles";
import { CLUB_EMAIL } from "@/lib/links";
import { pageMetadata } from "@/lib/metadata";

export const metadata: Metadata = pageMetadata({
  title: "Terms of use",
  description: "The rules for using the Roblox at UM website, in plain English.",
  path: "/terms",
});

const linkClass = "font-semibold text-maize underline underline-offset-2";

function Section({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <section className={`${card} p-5 sm:p-7`}>
      <h2 className="flex items-center gap-3 text-xl text-fg">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-elevated">
          <Icon aria-hidden="true" className="size-5 text-maize" />
        </span>
        {title}
      </h2>
      <div className="mt-4 space-y-3 leading-relaxed text-fg-2">{children}</div>
    </section>
  );
}

export default function TermsPage() {
  return (
    <div className={`${container} max-w-3xl! pt-10`}>
      <PageHeader label="Short and in plain English" title="Terms of use" />
      <div className="space-y-4">
        <Section icon={Users} title="Who runs this site">
          <p>
            Roblox at UM, a student organization at the University of Michigan. We&apos;re independent: not affiliated
            with or endorsed by Roblox Corporation.
          </p>
          <p>By using this site, you agree to these terms.</p>
        </Section>

        <Section icon={Handshake} title="Be decent">
          <ul className="list-disc space-y-1 pl-6 marker:text-maize">
            <li>Don&apos;t harass, threaten or bully anyone.</li>
            <li>Keep nicknames, Roblox usernames, team names and live-question answers free of anything offensive.</li>
            <li>Use your own umich.edu account, and only check in to events you&apos;re really at.</li>
            <li>Don&apos;t share game links meant for people at an event.</li>
            <li>Don&apos;t try to break the site or get at other people&apos;s data.</li>
          </ul>
        </Section>

        <Section icon={Gavel} title="What officers can do">
          <p>
            Officers can remove content or accounts that break these rules, or that cause problems for the club or its
            members.
          </p>
        </Section>

        <Section icon={TriangleAlert} title="No guarantees">
          <p>
            Students run this site for free, as it is. It might be down, wrong or change at any time, and events can move
            or be cancelled. We&apos;re not responsible for other sites we link to, including Roblox, which has its own
            terms.
          </p>
        </Section>

        <Section icon={Mail} title="Questions">
          <p>
            Email{" "}
            <a href={`mailto:${CLUB_EMAIL}`} className={linkClass}>
              {CLUB_EMAIL}
            </a>
            . What we store about you, and how to delete it, is on the{" "}
            <Link href="/privacy" className={linkClass}>
              privacy page
            </Link>
            . If these terms change, the new ones will be on this page.
          </p>
        </Section>
      </div>
    </div>
  );
}
