import { useSyncExternalStore } from "react";
import type { MyPresence } from "@/lib/presence";

/**
 * Where the signed-in member stands at the live events they're checked in to,
 * as the popup (LiveQuestionPopup) last read it. It alone listens for changes;
 * the card on Play shows the same rows and asks it to read again.
 */
const NONE: MyPresence[] = [];
let rows = NONE;
let read: (() => Promise<void>) | null = null;
const listeners = new Set<() => void>();

export function publishPresence(next: MyPresence[]) {
  rows = next;
  for (const l of listeners) l();
}

/** The popup is on the page and does the reading. Returns a cleanup. */
export function providePresence(reload: () => Promise<void>) {
  read = reload;
  return () => {
    if (read !== reload) return;
    read = null;
    publishPresence(NONE);
  };
}

export async function reloadPresence() {
  await read?.();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useMyPresence(): MyPresence[] {
  return useSyncExternalStore(subscribe, () => rows, () => NONE);
}
