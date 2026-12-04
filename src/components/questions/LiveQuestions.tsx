import { getMemberNav } from "@/lib/member-nav";
import { LiveQuestionPopup } from "./LiveQuestionPopup";

/**
 * Live-question popup for signed-in members, on the Check In / Play tab (the
 * nav shows Play instead of Check In while you're checked in to a live event).
 * Listens on the events you're checked in to that haven't ended.
 */
export async function LiveQuestions() {
  const nav = await getMemberNav(); // request-time (reads the session)
  if (!nav.member) return null;
  return <LiveQuestionPopup eventIds={nav.checkedIn.map((e) => e.id)} />;
}
