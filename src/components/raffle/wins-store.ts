import { useSyncExternalStore } from "react";
import type { MyWin } from "@/lib/raffle-wins";

/** The member's own raffle wins, as the popup (LiveQuestionPopup) last read them; Play lists them. */
const NONE: MyWin[] = [];
let rows = NONE;
const listeners = new Set<() => void>();

export function publishWins(next: MyWin[]) {
  rows = next.length ? next : NONE;
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useMyWins(): MyWin[] {
  return useSyncExternalStore(subscribe, () => rows, () => NONE);
}
