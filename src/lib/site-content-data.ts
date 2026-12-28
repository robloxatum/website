import "server-only";
import { cacheTag } from "next/cache";
import { rows } from "./last-good";
import { publicRead } from "./public-read";
import type { CommunityLink, FaqItem, FeaturedPanelContent, InvolvedRole, Milestone, WhatWeDoItem } from "./site-content";
import { createPublicClient } from "./supabase/public";

/**
 * Officer-editable content for the public pages (anon reads; RLS hides hidden
 * links). Cached, and refreshed right away when an officer saves on
 * /officer/content (cache tag "site-content"). If the database doesn't answer,
 * the last good content stays up (lib/last-good.ts).
 */
export const SITE_CONTENT_TAG = "site-content";

/** Shown community links, in order. */
export async function getCommunityLinks(): Promise<CommunityLink[]> {
  "use cache";
  cacheTag(SITE_CONTENT_TAG);
  return publicRead(
    "community links",
    async () => rows<CommunityLink[]>(await createPublicClient().from("community_links").select("label, url, blurb, visible").eq("visible", true).order("position")),
  );
}

export async function getJoinContent(): Promise<{ faq: FaqItem[]; whatWeDo: WhatWeDoItem[] }> {
  "use cache";
  cacheTag(SITE_CONTENT_TAG);
  return publicRead(
    "join content",
    async () => {
      const supabase = createPublicClient();
      const [faq, what] = await Promise.all([
        supabase.from("join_faq").select("question, answer").order("position"),
        supabase.from("join_what_we_do").select("key, title, body").order("position"),
      ]);
      return { faq: rows<FaqItem[]>(faq), whatWeDo: rows<WhatWeDoItem[]>(what) };
    },
  );
}

/** The home page Featured panel, or null when it's switched off. */
export async function getFeaturedPanel(): Promise<FeaturedPanelContent | null> {
  "use cache";
  cacheTag(SITE_CONTENT_TAG);
  const panel = await publicRead(
    "featured panel",
    async () => rows<FeaturedPanelContent | null>(await createPublicClient().from("featured_panel").select("enabled, title, body, link_text, link_href").maybeSingle()),
  );
  return panel?.enabled ? panel : null;
}

/** The About page: story, timeline and the shown people, in order. Null story if there is none. */
export async function getAboutContent(): Promise<{ story: string | null; timeline: Milestone[] }> {
  "use cache";
  cacheTag(SITE_CONTENT_TAG);
  return publicRead(
    "About page",
    async () => {
      const supabase = createPublicClient();
      const [story, timeline] = await Promise.all([
        supabase.from("about_story").select("body").maybeSingle(),
        supabase.from("about_timeline").select("date_label, title, body").order("position"),
      ]);
      return { story: rows<{ body: string } | null>(story)?.body ?? null, timeline: rows<Milestone[]>(timeline) };
    },
  );
}

export type PublicRole = InvolvedRole & { id: string };

/** The Get involved page: the committees and roles, and whether members can answer. An empty list counts as closed. */
export async function getInvolved(): Promise<{ open: boolean; roles: PublicRole[] }> {
  "use cache";
  cacheTag(SITE_CONTENT_TAG);
  return publicRead(
    "Get involved",
    async () => {
      const supabase = createPublicClient();
      const [form, roles] = await Promise.all([
        supabase.from("involved_form").select("is_open").maybeSingle(),
        supabase.from("involved_roles").select("id, name, blurb").eq("removed", false).order("position"),
      ]);
      const list = rows<PublicRole[]>(roles);
      return { open: rows<{ is_open: boolean } | null>(form)?.is_open === true && list.length > 0, roles: list };
    },
  );
}
