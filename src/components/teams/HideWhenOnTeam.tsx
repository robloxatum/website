"use client";

import { useTeamEvents } from "./team-events-store";

/**
 * Hides its children (the event's Game servers card on Play) while the member
 * is on a team at that event: their team card, with its own server link,
 * takes its place. Follows team changes live; before the first live read it
 * goes by what the server rendered.
 */
export function HideWhenOnTeam({ eventId, initiallyOnTeam, children }: { eventId: string; initiallyOnTeam: boolean; children: React.ReactNode }) {
  const known = useTeamEvents();
  const onTeam = known ? known.has(eventId) : initiallyOnTeam;
  return onTeam ? null : children;
}
