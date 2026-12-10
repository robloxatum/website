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

/**
 * Table → phrases the privacy page must contain, null for "no personal data",
 * or NOT_LISTED: holds member data the page doesn't list, by the owner's choice.
 */
const NOT_LISTED = "not listed on the page (owner's choice, 2026-12-06)";
const COVERED = {
  "public.profiles": ["Your name, umich.edu email and uniqname (from Google)", "Your nickname and Roblox username", "Roblox user ID"],
  "public.attendance": ["checked in to", "marks you as attended by hand, we note that, and who added it"],
  "public.event_rsvps": ["Which events you RSVP'd to"],
  "public.raffle_draws": ["Raffle draws you're part of", "only your first name and last initial"],
  // Member data the page doesn't list.
  "public.question_answers": NOT_LISTED, // answers, with who sent them (never shown)
  "public.poll_voters": NOT_LISTED, // who voted in a poll (never shown; no picks)
  "public.poll_votes": NOT_LISTED, // poll picks (no voter; counts only to officers)
  "public.event_team_members": NOT_LISTED, // which team a member is on (teammates and the projector see "First L.")
  "public.event_teams": NOT_LISTED, // an event's teams and their private server links
  "public.event_team_settings": NOT_LISTED, // an event's team settings
  "public.push_subscriptions": NOT_LISTED, // device notification addresses
  "private.checkin_failures": NOT_LISTED, // times of wrong check-in codes
  "private.roblox_lookups": NOT_LISTED, // times of Roblox username changes
  // Only which officer made or changed something (created_by / updated_by), not
  // member data. The short page (2026-12-06) doesn't list officer records.
  "public.events": null,
  "public.raffle_wheels": null,
  "public.event_questions": null,
  "public.event_polls": null,
  "public.event_poll_options": null,
  "public.site_content_edits": null,
  "public.event_game_servers": null,
  "public.event_codes": null,
  "public.event_reminders_sent": null,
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
      if (COVERED[t] === NOT_LISTED) continue;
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
      "only when 10 or more did",
      "mailto:${CONTACT_EMAIL}",
      "from your umich.edu address",
    ]) {
      assert.ok(page.includes(phrase), phrase);
    }
  });

  it("no longer makes the claims the site didn't keep", () => {
    assert.doesNotMatch(page, /These are deleted after a day/);
    assert.doesNotMatch(page, /The only cookie/);
    // No fixed time commitments.
    assert.doesNotMatch(page, /within (a|one|two|\d+) (day|week|month)s?/i);
    assert.doesNotMatch(page, /when you graduate/i);
  });
});
