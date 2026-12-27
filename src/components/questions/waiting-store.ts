import { useSyncExternalStore } from "react";

/**
 * Open polls and questions someone closed with "Not now". The popup
 * (LiveQuestionPopup) keeps the list; Play shows it, with a way back to each.
 */
export type Waiting = { key: string; kind: "question" | "poll"; text: string };

const NONE: Waiting[] = [];
let items = NONE;
let reopen: ((key: string) => void) | null = null;
const listeners = new Set<() => void>();

export function publishWaiting(next: Waiting[], open: (key: string) => void) {
  reopen = open;
  if (!next.length && !items.length) return;
  items = next.length ? next : NONE;
  for (const l of listeners) l();
}

/** Puts its popup back up. */
export const openWaiting = (key: string) => reopen?.(key);

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useWaiting = () => useSyncExternalStore(subscribe, () => items, () => NONE);
