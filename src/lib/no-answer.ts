import { useSyncExternalStore } from "react";

/** How long a save can go without an answer before the page says so. */
export const NO_ANSWER_MS = 15_000;

/**
 * Saves the server hasn't answered for a while (see NoAnswerNotice). Kept
 * outside React's state on purpose: Next runs one server action at a time and
 * holds later updates back until the stuck one ends, so an error put in state
 * wouldn't show up either.
 */
let late = 0;
const listeners = new Set<() => void>();
const change = (by: number) => {
  late += by;
  listeners.forEach((fn) => fn());
};

/** The promise itself; while it's overdue, the page says it may not have saved. */
export function watchAnswer<T>(promise: Promise<T>, ms = NO_ANSWER_MS): Promise<T> {
  let counted = false;
  const timer = setTimeout(() => {
    counted = true;
    change(1);
  }, ms);
  return promise.finally(() => {
    clearTimeout(timer);
    if (counted) change(-1);
  });
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const anyOverdue = () => late > 0;
export const useNoAnswer = () => useSyncExternalStore(subscribe, anyOverdue, () => false);
