import { getMemberNav } from "@/lib/member-nav";
import { getMyTeams } from "@/lib/my-teams";
import { MyTeamCards } from "./MyTeamCards";

/**
 * "You're on Team Red" cards for a signed-in member, on Play and Check In:
 * one per event they're checked in to (that hasn't ended) where they're on a
 * team. Only their own team, from my_event_teams().
 */
export async function MyTeams({ className = "" }: { className?: string }) {
  const nav = await getMemberNav(); // request-time (reads the session)
  if (!nav.member) return null;
  // Never the links: they'd stay in the page's source after a move to another team.
  const initial = (await getMyTeams())?.map((r) => ({ ...r, url: null, host: null })) ?? null;
  return <MyTeamCards eventIds={nav.checkedIn.map((e) => e.id)} initial={initial} className={className} />;
}
