"use client";

import type { RealtimeChannel } from "@supabase/supabase-js";
import { loadClient } from "./supabase/client-lazy";

/**
 * A phone's one live channel for an event, event:<event id> (officers and
 * checked-in members may listen). Every part of the page that follows the event
 * shares it, so 100 phones reconnecting ask for one channel each rather than
 * five. A message's name says what to read again; it carries nothing else.
 */
export type EventPart = "game" | "question" | "poll" | "rollcall" | "team";

type Listener = { part: EventPart; onChange: () => void; onLive?: (live: boolean) => void };
type Shared = { listeners: Set<Listener>; live: boolean; channel?: RealtimeChannel; removeTimer?: ReturnType<typeof setTimeout> };
const shared = new Map<string, Shared>();

/** Calls onChange when that part changes and after each (re)connect; `onLive` says whether changes are arriving. Returns an unsubscribe. */
export function listenToEvent(eventId: string, part: EventPart, onChange: () => void, onLive?: (live: boolean) => void): () => void {
  let entry = shared.get(eventId);
  if (!entry) {
    entry = { listeners: new Set(), live: false };
    shared.set(eventId, entry);
    void connect(eventId, entry).catch((e) => console.warn("Live updates failed", e)); // everything also asks on its own
  }
  const current = entry;
  clearTimeout(current.removeTimer);
  const listener: Listener = { part, onChange, onLive };
  current.listeners.add(listener);
  if (current.live) onLive?.(true);
  return () => {
    current.listeners.delete(listener);
    if (current.listeners.size > 0) return;
    // A moment's grace, so moving to another page keeps it.
    current.removeTimer = setTimeout(() => {
      if (current.listeners.size > 0 || shared.get(eventId) !== current) return;
      shared.delete(eventId);
      const { channel } = current;
      if (channel) void loadClient().then((supabase) => supabase.removeChannel(channel));
    }, 1000);
  };
}

async function connect(eventId: string, entry: Shared) {
  const supabase = await loadClient();
  await supabase.realtime.setAuth(); // private channels authorize with the user's JWT
  if (shared.get(eventId) !== entry) return; // removed meanwhile
  entry.channel = supabase
    .channel(`event:${eventId}`, { config: { private: true } })
    .on("broadcast", { event: "*" }, ({ event }) => entry.listeners.forEach((l) => l.part === event && l.onChange()))
    .subscribe((status) => {
      entry.live = status === "SUBSCRIBED";
      entry.listeners.forEach((l) => {
        l.onLive?.(entry.live);
        if (entry.live) l.onChange(); // catch up after (re)connecting
      });
    });
}
