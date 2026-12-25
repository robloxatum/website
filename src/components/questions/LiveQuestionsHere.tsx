"use client";

import { usePathname } from "next/navigation";
import { LiveQuestionPopup } from "./LiveQuestionPopup";

/**
 * Members who aren't checked in anywhere have nothing to answer, so their pages
 * don't ask the database. Except on Check In and Play, where a check-in may
 * have only just happened.
 */
export function LiveQuestionsHere({ eventIds }: { eventIds: string[] }) {
  const pathname = usePathname();
  if (!eventIds.length && pathname !== "/checkin" && pathname !== "/play") return null;
  return <LiveQuestionPopup eventIds={eventIds} />;
}
