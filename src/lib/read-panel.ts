"use client";

import { useCallback, useEffect, useId, useSyncExternalStore } from "react";
import { PANEL_READS, type Panel, type PanelData } from "./panel-reads";
import { loadClient } from "./supabase/client-lazy";
import { useRefresh } from "./use-live-topics";
import { withTimeout } from "./with-timeout";

const BROWSER_MS = 4_000;
const SERVER_MS = 6_000;
/** After a read from the browser fails, how long to go straight to our server. */
const SKIP_BROWSER_MS = 60_000;
let skipBrowserUntil = 0;

/**
 * One officer panel's data. The browser asks the database itself; some browsers
 * can't (an extension, or an app's built-in browser, blocks it), so then our
 * own server is asked for the same thing. Throws when neither answers.
 */
export async function readPanel<P extends Panel>(panel: P, eventId: string): Promise<PanelData[P]> {
  if (Date.now() >= skipBrowserUntil) {
    try {
      return await withTimeout(loadClient().then((supabase) => PANEL_READS[panel](supabase, eventId)), BROWSER_MS);
    } catch {
      skipBrowserUntil = Date.now() + SKIP_BROWSER_MS;
    }
  }
  const res = await fetch(`/officer/events/${eventId}/live?panel=${panel}`, { cache: "no-store", signal: AbortSignal.timeout(SERVER_MS) });
  if (!res.ok) throw new Error(`Couldn't read ${panel} (${res.status})`);
  return (await res.json()) as PanelData[P];
}

// Which screens on this page couldn't read their data last time.
const failing = new Set<string>();
const listeners = new Set<() => void>();
export function setFailing(id: string, on: boolean) {
  if (failing.has(id) === on) return;
  if (on) failing.add(id);
  else failing.delete(id);
  listeners.forEach((fn) => fn());
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** True while something on this page can't get new data. */
export const useLiveFailing = () => useSyncExternalStore(subscribe, () => failing.size > 0, () => false);

/** Re-reads a panel (see useRefresh()) into `apply`. On failure what's on screen stays, and useLiveFailing() says so. */
export function usePanel<P extends Panel>(panel: P, eventId: string, apply: (data: PanelData[P]) => void): () => Promise<void> {
  const id = useId();
  useEffect(() => () => setFailing(id, false), [id]);
  return useRefresh(
    useCallback(
      async (isNewest) => {
        try {
          const data = await readPanel(panel, eventId);
          if (!isNewest()) return;
          setFailing(id, false);
          apply(data);
        } catch (e) {
          if (isNewest()) setFailing(id, true);
          throw e;
        }
      },
      [panel, eventId, apply, id],
    ),
  );
}
