"use client";

import { useEffect, useMemo, useRef } from "react";
import { singleFlight } from "./single-flight";
import { loadClient } from "./supabase/client-lazy";

/**
 * Calls `onChange` whenever an empty "changed" broadcast arrives on any of the
 * private Realtime `topics` (the database's Realtime policies decide who may
 * listen), after each (re)connect, every `pollMs` in case the socket drops,
 * when the tab becomes visible again, and (with `fireOnMount`) right away,
 * even with no topics to listen to. The caller then re-reads what it
 * shows through RLS or the database functions: the messages carry nothing.
 */
export function useLiveTopics(topics: string[], onChange: () => void, pollMs = 15_000, fireOnMount = false) {
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });
  const key = [...new Set(topics)].sort().join(",");

  useEffect(() => {
    const names = key ? key.split(",") : [];
    let cancelled = false;
    const fire = () => {
      if (!cancelled) latest.current();
    };
    const channels: { topic: string; remove: () => void }[] = [];
    if (fireOnMount) queueMicrotask(fire);

    void (async () => {
      if (!names.length) return;
      const supabase = await loadClient();
      await supabase.realtime.setAuth(); // private channels authorize with the user's JWT
      for (const topic of names) {
        if (cancelled) return;
        // The client hands back an existing channel for the same topic; start clean.
        const old = supabase.getChannels().find((c) => c.topic === `realtime:${topic}`);
        if (old) await supabase.removeChannel(old);
        const channel = supabase
          .channel(topic, { config: { private: true } })
          .on("broadcast", { event: "changed" }, fire)
          .subscribe((status) => {
            if (status === "SUBSCRIBED") fire(); // catch up after (re)connecting
          });
        channels.push({ topic, remove: () => void supabase.removeChannel(channel) });
      }
      if (cancelled) channels.forEach((c) => c.remove());
    })();

    const poll = setInterval(fire, pollMs);
    const onVisible = () => document.visibilityState === "visible" && fire();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
      channels.forEach((c) => c.remove());
    };
  }, [key, pollMs, fireOnMount]);
}

/**
 * A re-read for useLiveTopics() and for after an action: one at a time, plus
 * one more for whatever changed meanwhile (see singleFlight()). Wrap `read` in
 * useCallback, and apply its result only if `isNewest()` is still true.
 */
export function useRefresh(read: (isNewest: () => boolean) => Promise<void>): () => Promise<void> {
  return useMemo(
    () =>
      singleFlight(async (isNewest) => {
        try {
          await read(isNewest);
        } catch (e) {
          // Offline: keep what's on screen; the next poll or message reads again.
          console.warn("Live refresh failed", e);
        }
      }),
    [read],
  );
}
