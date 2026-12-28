// Security audit 3, L-2: the privacy page says what the site actually stores,
// shares and keeps. Every table in the migrations must be listed here, either
// with the words on the privacy page that cover it or as holding no personal
// data, so a new table fails this test until the page is updated. Run: npm test
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

const page = readFileSync(new URL("../src/app/(main)/privacy/page.tsx", import.meta.url), "utf8")
  .replace(/&apos;|&rsquo;/g, "'")
  .replace(/&ldquo;|&rdquo;/g, '"')
  .replace(/\s+/g, " ");

const migrationsDir = new URL("../supabase/migrations/", import.meta.url);
/** Tables that exist after every migration has run, in order. */
function tables() {
  const live = new Set();
  for (const f of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = readFileSync(new URL(f, migrationsDir), "utf8").replace(/--.*$/gm, "");
    for (const m of sql.matchAll(/\b(create|drop) table (?:if (?:not )?exists )?([a-z_]+\.[a-z_]+)/gi)) {
      if (m[1].toLowerCase() === "create") live.add(m[2]);
      else live.delete(m[2]);
    }
  }
  return [...live].sort();
}

/** Table → phrases the privacy page must contain, or null for "no member data". */
const COVERED = {
  "public.profiles": ["Your name, umich.edu email and uniqname (from Google)", "Your nickname and Roblox username", "Roblox user ID", "Your club role or title, if the owner gives you one. Only you and officers see it"],
  "public.attendance": [
    "checked in to",
    "marks you as attended by hand, we note that, and who added it",
    "whether an officer added your attendance by hand",
  ],
  "public.event_rsvps": ["Which events you RSVP'd to"],
  "public.raffle_draws": ["Raffle draws you're part of", "only your first name and last initial"],
  "public.question_answers": ["Your live-question answers", "no one sees who answered or how you voted", "We store who sent each answer"],
  "public.poll_voters": ["that you voted (never how), only so each person takes part once"],
  "private.poll_counts": ["poll votes. They're anonymous on the site", "For polls we keep only a total for each option"],
  "public.event_team_members": ["Which team you're on at an event", "Your teammates:</span> your first name and last initial"],
  "public.event_presence": ["whether you're marked as still here or as left (only officers see that)"],
  "public.push_subscriptions": ["Your device's notification address, if you turn on notifications", "we use your RSVPs to choose which ones you get"],
  "private.checkin_failures": ["Short-term security records, like wrong check-in codes, to stop abuse"],
  "private.roblox_lookups": ["Short-term security records"], // times of Roblox username changes
  "private.rsvp_changes": ["Short-term security records"], // times of RSVP changes
  "private.audit_log": ["removes your check-in, or an officer skips your raffle win: who did it, when and, for a check-in, why", "Only the owner can see this log"],
  // An event's teams (names, colors, server links) and settings: no members in them.
  "public.event_teams": null,
  "public.event_team_settings": null,
  // When an event's roll call started and ends: nobody in it.
  "public.event_roll_calls": null,
  // Only which officer made or changed something (created_by / updated_by), not
  // member data. The short page (2026-12-06) doesn't list officer records.
  "public.events": null,
  "public.raffle_wheels": null,
  "public.event_questions": null,
  // What's on an event's projector, and paired screens: which officer set it, and a spin's names.
  "public.event_projector": ["The raffle screen shows only your first name and last initial"],
  "private.site_errors": ["If a page breaks: the error message and which page it was, not who was using it", "about 30 days after the error last happens", "emailed to the club through Resend"],
  "private.browser_report_counts": ["Short-term security records"], // a keyed hash of the sender's address, for a day at most
  "private.join_sources": ["How many new members each flyer or post brings in a week", "only a count, not who"],
  "private.tabling_sessions": ["each time we have a table on campus: only a count, not who"],
  "private.projector_screens": ["keep a projector screen paired with an event"],
  "public.event_polls": null,
  "public.event_poll_options": null,
  "public.site_content_edits": null,
  "public.event_game_servers": null,
  "public.event_codes": null,
  "private.past_event_codes": null,
  "public.event_reminders_sent": null,
  "public.rsvp_reminders_sent": null, // which events, not who
  "private.reminder_settings": null,
  "private.reminder_calls": null,
  "public.involved_answers": ["If you fill in the Get involved form: what you picked and why", "a year after you last saved it", "They also see Get involved answers"],
  "public.involved_picks": ["what you picked and why"],
  "public.involved_roles": null,
  "public.involved_form": null,
  "public.announcements": null,
  "public.community_links": null,
  "public.featured_panel": null,
  "public.join_faq": null,
  "public.join_what_we_do": null,
  "public.about_story": null,
  "public.about_timeline": null,
};

describe("privacy page", () => {
  it("covers every table in the database", () => {
    for (const t of tables()) {
      assert.ok(t in COVERED, `${t} is new: add what it stores to the privacy page and to COVERED here`);
      for (const phrase of COVERED[t] ?? []) assert.ok(page.includes(phrase), `${t}: the page says "${phrase}"`);
    }
  });

  it("states sharing with Roblox, cookies, retention and data outside the site", () => {
    for (const phrase of [
      "we send your Roblox username to Roblox to find your avatar",
      "avatars load from Roblox's servers",
      "We don't sell it, show ads or share it",
      "Supabase (database and sign-in) and Vercel",
      "Our cookies only keep you signed in",
      "while the club needs it for its records",
      "To delete your account, email",
      "Your optional details, answers and RSVPs are removed; your name, event attendance and any raffle wins stay in the club's records so we can verify attendance with the university.",
      "only when 10 or more did",
      "mailto:${CONTACT_EMAIL}",
      "from your umich.edu address",
      "including who sent each live-question answer. They're encrypted and deleted after 90 days",
    ]) {
      assert.ok(page.includes(phrase), phrase);
    }
  });

  it("no longer makes the claims the site didn't keep", () => {
    assert.doesNotMatch(page, /Delete my account/); // members email us; only the owner can delete
    assert.doesNotMatch(page, /These are deleted after a day/);
    assert.doesNotMatch(page, /The only cookie/);
    // No fixed time commitments.
    assert.doesNotMatch(page, /within (a|one|two|\d+) (day|week|month)s?/i);
    assert.doesNotMatch(page, /when you graduate/i);
  });
});
