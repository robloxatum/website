import { useSyncExternalStore } from "react";

/**
 * While a check-in's result is on screen, live questions, polls and roll calls
 * wait: they used to cover "You're checked in!" within a second.
 */
let holds = 0;
const listeners = new Set<() => void>();
const change = (by: number) => {
  holds += by;
  listeners.forEach((fn) => fn());
};

/** Holds popups until the returned function is called. */
export function holdPopups(): () => void {
  let held = true;
  change(1);
  return () => {
    if (held) change(-1);
    held = false;
  };
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const usePopupsHeld = () => useSyncExternalStore(subscribe, () => holds > 0, () => false);
