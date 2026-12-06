import { Suspense } from "react";
import { FOUNDERS, isLinkedInProfileUrl } from "@/content/founders";
import { fullAvatarsFor } from "@/lib/roblox";
import { type FounderCardData, FoundersGrid } from "./About";

/**
 * The founders (src/content/founders.ts) with their full-body Roblox avatars,
 * for the home page. Names and roles straight away; avatars stream in (never
 * wait on Roblox). Same data and rules as /about.
 */
export function FoundersWithAvatars({ compact = false }: { compact?: boolean }) {
  return (
    <Suspense fallback={<FoundersGrid people={founderCards(null)} compact={compact} />}>
      <FoundersLoaded compact={compact} />
    </Suspense>
  );
}

/** Looked up from the usernames (cached about an hour; initials if Roblox fails). */
async function FoundersLoaded({ compact }: { compact: boolean }) {
  const avatars = await fullAvatarsFor(FOUNDERS.map((f) => ({ roblox_username: f.robloxUsername })));
  return <FoundersGrid people={founderCards(avatars)} compact={compact} />;
}

/**
 * What the browser gets for each founder: name, role, one-liner and avatar
 * URL. Never the Roblox username (it's only used on the server, above).
 */
function founderCards(avatars: (string | null)[] | null): FounderCardData[] {
  return FOUNDERS.map((f, i) => ({
    name: f.name,
    role: f.role,
    blurb: f.oneLiner ?? "",
    avatar: avatars?.[i] ?? null,
    linkedin: isLinkedInProfileUrl(f.linkedin) ? f.linkedin : null,
  }));
}
