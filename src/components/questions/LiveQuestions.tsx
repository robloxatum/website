import { getMemberNav } from "@/lib/member-nav";
import { LiveQuestionsHere } from "./LiveQuestionsHere";

/**
 * Live questions, polls and roll calls, popping up on whichever page a member
 * at an event has open (SiteChrome). Listens on the events they're checked in
 * to that haven't ended; nothing for anyone else.
 */
export async function LiveQuestions() {
  const nav = await getMemberNav(); // request-time (reads the session)
  if (!nav.member) return null;
  return <LiveQuestionsHere eventIds={nav.checkedIn.map((e) => e.id)} />;
}
