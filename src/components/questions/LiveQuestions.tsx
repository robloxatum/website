import { getProfile } from "@/lib/auth";
import { getMemberNav } from "@/lib/member-nav";
import { LiveQuestionsHere } from "./LiveQuestionsHere";

/**
 * Live questions, polls, roll calls and raffle wins, popping up on whichever page a member
 * at an event has open (SiteChrome). Listens on the events they're checked in
 * to that haven't ended; nothing for anyone else.
 */
export async function LiveQuestions() {
  const nav = await getMemberNav(); // request-time (reads the session)
  const profile = await getProfile();
  if (!nav.member || !profile) return null;
  return <LiveQuestionsHere userId={profile.id} eventIds={nav.checkedIn.map((e) => e.id)} />;
}
