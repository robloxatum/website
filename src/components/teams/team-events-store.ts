import { useSyncExternalStore } from "react";

/**
 * The events where the signed-in member is on a team, as MyTeamCards last read
 * them (live). null until it has read them once on this page: until then,
 * whoever asks falls back to what the server knew when it rendered.
 */
let current: ReadonlySet<string> | null = null;
const listeners = new Set<() => void>();

export function publishTeamEvents(ids: string[] | null) {
  const next = ids ? new Set(ids) : null;
  const same = next && current ? next.size === current.size && [...next].every((id) => current!.has(id)) : next === current;
  if (same) return;
  current = next;
  for (const l of listeners) l();
}

/** Called after each live read of the member's teams (someone joined, moved, or teams changed). */
const readers = new Set<() => void>();
export const teamsRead = () => readers.forEach((fn) => fn());
export function onTeamsRead(fn: () => void) {
  readers.add(fn);
  return () => void readers.delete(fn);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useTeamEvents(): ReadonlySet<string> | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}
