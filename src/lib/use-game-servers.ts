"use client";

import type { RealtimeChannel } from "@supabase/supabase-js";
import { useEffect, useState } from "react";
import { sortServers, suggestServer, type GameServer } from "./game-links";
import { loadClient } from "./supabase/client-lazy";

export type GameServersState =
  | { status: "loading" }
  | { status: "failed" } // couldn't find out (it keeps trying)
  | { status: "waiting" } // nothing posted (or not readable yet, e.g. before the event starts)
  | { status: "live"; servers: GameServer[]; suggestedId: string | null }
  | { status: "ended" };

/**
 * One shared Realtime subscription per event. The Supabase client hands back
 * the SAME channel for a repeated topic, so separate subscribers (the nav's
 * Play button and the Join panel on /play, say) must share it: subscribing
 * twice fails, and one unsubscribing would cut the other off.
 */
type Shared = { listeners: Set<() => void>; channel?: RealtimeChannel; removeTimer?: ReturnType<typeof setTimeout> };
const shared = new Map<string, Shared>();

/** Calls onChange when the event's servers change and after each (re)connect. Returns an unsubscribe. */
function listenForChanges(eventId: string, onChange: () => void): () => void {
  let entry = shared.get(eventId);
  if (!entry) {
    const created: Shared = { listeners: new Set() };
    shared.set(eventId, created);
    const notify = () => created.listeners.forEach((fn) => fn());
    void (async () => {
      const supabase = await loadClient();
      if (shared.get(eventId) !== created) return; // removed meanwhile
      const channel = supabase.channel(`game:${eventId}`, { config: { private: true } });
      created.channel = channel;
      await supabase.realtime.setAuth(); // private channels authorize with the user's JWT
      if (shared.get(eventId) !== created) return void supabase.removeChannel(channel);
      channel
        .on("broadcast", { event: "changed" }, notify)
        .subscribe((status) => {
          if (status === "SUBSCRIBED") notify(); // catch up after (re)connecting
        });
    })();
    entry = created;
  }
  const current = entry;
  clearTimeout(current.removeTimer);
  current.listeners.add(onChange);
  return () => {
    current.listeners.delete(onChange);
    if (current.listeners.size > 0) return;
    // Short grace period so a quick unmount/remount (navigation, Strict Mode) reuses it.
    current.removeTimer = setTimeout(() => {
      if (current.listeners.size > 0 || shared.get(eventId) !== current) return;
      shared.delete(eventId);
      const channel = current.channel;
      if (channel) void loadClient().then((supabase) => supabase.removeChannel(channel));
    }, 1000);
  };
}

/** Longest single setTimeout browsers allow (~24.8 days); anything later is just "not now". */
const MAX_TIMEOUT = 2 ** 31 - 1;

/**
 * The event's live game servers, kept up to date:
 * - a database trigger sends an EMPTY "changed" message on the private
 *   Realtime topic game:<event id> (officers and checked-in members may
 *   listen); we then re-read the servers through RLS, which only returns them
 *   to officers or to members checked in while the event is live;
 * - re-check when the event starts and hide them when it ends;
 * - a slow poll and a refetch on focus cover a dropped socket.
 *
 * `withUrl` false: only find out HOW MANY servers are up (and how many are
 * full); the projector and the nav dot never load the links themselves.
 */
export function useGameServers(eventId: string, startsAt: string, endsAt: string, withUrl = true): GameServersState {
  const [state, setState] = useState<GameServersState>(() =>
    Date.now() >= new Date(endsAt).getTime() ? { status: "ended" } : { status: "loading" },
  );

  useEffect(() => {
    const endMs = new Date(endsAt).getTime();
    if (Date.now() >= endMs) return; // already "ended" (initial state)
    const client = loadClient();
    let cancelled = false;
    // The member's place in the check-in order never changes: ask once.
    let order: number | null | undefined;

    // Nothing read yet and it isn't coming: say so rather than "waiting".
    const failed = () => !cancelled && setState((s) => (s.status === "loading" ? { status: "failed" } : s));
    const slow = setTimeout(failed, 12_000);
    const refetch = () => void read().catch(failed);

    async function read() {
      if (cancelled) return;
      if (Date.now() >= endMs) return setState({ status: "ended" });
      const supabase = await client;
      if (cancelled) return;
      const { data, error } = await supabase
        .from("event_game_servers")
        .select(withUrl ? "id, url, label, is_full, position, host, created_at" : "id, is_full, position, created_at")
        .eq("event_id", eventId)
        .returns<(Partial<GameServer> & { id: string; is_full: boolean; position: number; created_at: string })[]>();
      if (cancelled) return;
      if (error) return failed(); // keep what we have; the poll tries again
      if (!data.length) return setState({ status: "waiting" });
      const servers = sortServers(data).map((s) => ({ id: s.id, url: s.url ?? "", label: s.label ?? "", is_full: s.is_full, position: s.position, host: s.host ?? null }));
      let suggestedId: string | null = null;
      if (withUrl && servers.filter((s) => !s.is_full).length >= 2) {
        if (order === undefined) {
          const { data: n, error: orderError } = await supabase.rpc("my_checkin_order", { p_event_id: eventId });
          if (cancelled) return;
          if (!orderError) order = typeof n === "number" ? n : null;
        }
        suggestedId = suggestServer(servers, order ?? null)?.id ?? null;
      }
      setState({ status: "live", servers, suggestedId });
    }

    const unlisten = listenForChanges(eventId, refetch);
    refetch();

    const timers: ReturnType<typeof setTimeout>[] = [];
    const at = (iso: string, fn: () => void) => {
      const ms = new Date(iso).getTime() - Date.now();
      if (ms > 0 && ms < MAX_TIMEOUT) timers.push(setTimeout(fn, ms + 500));
    };
    at(startsAt, refetch); // servers become readable when the event goes live
    at(endsAt, () => setState({ status: "ended" }));

    const poll = setInterval(refetch, 30000);
    const onFocus = () => document.visibilityState === "visible" && refetch();
    document.addEventListener("visibilitychange", onFocus);

    return () => {
      cancelled = true;
      clearTimeout(slow);
      timers.forEach(clearTimeout);
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onFocus);
      unlisten();
    };
  }, [eventId, startsAt, endsAt, withUrl]);

  return state;
}
