import { useEffect } from "react";
import { announceDueWins } from "@/app/(officer)/officer/projector-actions";
import { attempt } from "./attempt";

/** A little after a win is due (2 minutes after the wheel stops). */
const AFTER_MS = 135_000;

/**
 * A winner is on this officer's screen: if nobody spins again or moves on, ask
 * the server to announce them once it's time. The server does it by itself too
 * (announceAfterSpin()); this is for when that request was cut short.
 */
export function useAnnounceWin(drawId: string | null) {
  useEffect(() => {
    if (!drawId) return;
    const t = setTimeout(() => void attempt(() => announceDueWins()), AFTER_MS);
    return () => clearTimeout(t);
  }, [drawId]);
}
