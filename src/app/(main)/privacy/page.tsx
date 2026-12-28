import { Database, Eye, ShieldCheck, Trash2, type LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import { CLUB_EMAIL } from "@/lib/links";
import { pageMetadata } from "@/lib/metadata";
import Link from "next/link";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/ui/Primitives";
import { card, container } from "@/components/ui/styles";

export const metadata: Metadata = pageMetadata({
  title: "Privacy",
  description: "What Roblox at UM stores about members, why, and who can see it.",
  path: "/privacy",
});

const CONTACT_EMAIL = CLUB_EMAIL;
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

export default function PrivacyPage() {
  return (
    <div className={`${container} max-w-3xl! pt-10`}>
      <PageHeader label="The boring but important part" title="Privacy" />
      <div className="space-y-4">
        <Section icon={Database} title="What we store">
          <p>When you sign in with your umich.edu Google account, we store:</p>
          <ul className="list-disc space-y-1 pl-6 marker:text-maize">
            <li>Your name, umich.edu email and uniqname (from Google)</li>
            <li>
              Your nickname and Roblox username, if you add them. We look up your Roblox user ID to show your avatar.
            </li>
            <li>
              Which events you RSVP&apos;d to and checked in to. If the club&apos;s owner marks you as attended by hand,
              we note that, and who added it.
            </li>
            <li>Raffle draws you&apos;re part of. The raffle screen shows only your first name and last initial.</li>
            <li>
              Your live-question answers and poll votes. They&apos;re anonymous on the site: no one sees who answered or
              how you voted. We store who sent each answer, and that you voted (never how), only so each person takes
              part once. For polls we keep only a total for each option.
            </li>
            <li>
              If the club&apos;s owner removes your check-in, or an officer skips your raffle win: who did it, when and,
              for a check-in, why. We also log when attendance is added by hand, when an officer marks you as here or left,
              when an account is deleted, when someone&apos;s club role changes, and when officers export records. Only the
              owner can see this log.
            </li>
            <li>
              Which team you&apos;re on at an event, whether you&apos;re marked as still here or as left (only officers see
              that), and whether an officer added your attendance by hand.
            </li>
            <li>Your club role or title, if the owner gives you one. Only you and officers see it.</li>
            <li>
              How many new members each flyer or post brings in a week, and each time we have a table on campus: only a count, not who. If you opened a link with
              a flyer&apos;s label in it, your browser remembers the label until you close the tab, and it&apos;s counted when you finish
              signing up.
            </li>
            <li>
              Your device&apos;s notification address, if you turn on notifications. If you turn on event reminders, we use
              your RSVPs to choose which ones you get.
            </li>
            <li>
              If you fill in the Get involved form: what you picked and why. We delete it when you withdraw it, or a year
              after you last saved it.
            </li>
            <li>Short-term security records, like wrong check-in codes, to stop abuse.</li>
            <li>
              If a page breaks: the error message and which page it was, not who was using it. We remove email addresses
              and codes from the message where we can. We delete these about 30 days after the error last happens.
            </li>
          </ul>
        </Section>

        <Section icon={Eye} title="Who can see it">
          <ul className="list-disc space-y-2 pl-6 marker:text-maize">
            <li>
              <span className="font-semibold text-fg">You:</span> your profile, check-ins and RSVPs.
            </li>
            <li>
              <span className="font-semibold text-fg">Officers:</span> members&apos; names, emails, uniqnames, Roblox
              usernames, check-ins, RSVPs and raffle winners. They can export these for club records. They also see Get involved answers.
            </li>
            <li>
              <span className="font-semibold text-fg">Your teammates:</span> your first name and last initial.
            </li>
            <li>
              <span className="font-semibold text-fg">Everyone:</span> event details, and how many people came (only
              when 10 or more did).
            </li>
          </ul>
        </Section>

        <Section icon={ShieldCheck} title="How we use it">
          <p>
            Only to run the club. We don&apos;t sell it, show ads or share it. The only exception is Roblox: we send your
            Roblox username to Roblox to find your avatar, and avatars load from Roblox&apos;s servers.
          </p>
          <p>
            It&apos;s kept with Supabase (database and sign-in) and Vercel (the website and cookie-free page-visit
            counts). Our cookies only keep you signed in, or keep a
            projector screen paired with an event.
          </p>
          <p>
            Error messages are also emailed to the club through Resend, an email service, which keeps a copy for 30 days.
          </p>
        </Section>

        <Section icon={Trash2} title="Keeping and deleting it">
          <p>
            We keep your data while the club needs it for its records. You can remove your nickname or Roblox username
            on your{" "}
            <Link href="/profile" className={linkClass}>
              profile
            </Link>{" "}
            at any time.
          </p>
          <p>
            We also keep private backups on GitHub. Full backups hold everything listed above, including who sent each
            live-question answer. They&apos;re encrypted and deleted after 90 days. Attendance records are kept permanently.
          </p>
          <p>
            To delete your account, email{" "}
            <a href={`mailto:${CONTACT_EMAIL}`} className={linkClass}>
              {CONTACT_EMAIL}
            </a>{" "}
            from your umich.edu address. Your optional details, answers and RSVPs are removed; your name, event attendance
            and any raffle wins stay in the club&apos;s records so we can verify attendance with the university.
          </p>
        </Section>
      </div>
    </div>
  );
}
