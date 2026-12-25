"use client";

import QRCode from "qrcode";
import { useEffect, useId, useRef, useState } from "react";
import { readPanel, setFailing } from "@/lib/read-panel";
import { createClient } from "@/lib/supabase/client";
import type { CheckinFlags } from "@/app/(officer)/officer/actions";

/**
 * The live check-in count for a projector view: a database trigger broadcasts
 * the new count on a private channel only officers can join (check-ins AND
 * removals), and says when check-in is opened or closed or the event changes
 * state, so every officer's screen follows at once. A slow poll keeps the count and the check-in state (`setFlags`)
 * right if the socket drops. `bump` goes up on each new check-in (for a pop).
 */
export function useCheckinLive(eventId: string, initialCount: number, setFlags: (flags: CheckinFlags) => void) {
  const [count, setCount] = useState(initialCount);
  const countRef = useRef(initialCount);
  const [bump, setBump] = useState(0);
  const id = useId();

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;

    function applyCount(c: number) {
      if (cancelled) return;
      if (c > countRef.current) setBump((b) => b + 1);
      countRef.current = c;
      setCount(c);
    }

    async function refetch() {
      try {
        const { count: c, flags } = await readPanel("checkin", eventId);
        if (cancelled) return;
        setFailing(id, false);
        applyCount(c);
        if (flags) setFlags(flags);
      } catch {
        // Keep what's on screen; the next poll asks again.
        if (!cancelled) setFailing(id, true);
      }
    }

    let channel: ReturnType<typeof supabase.channel> | null = null;
    void (async () => {
      // Private channels authorize with the user's JWT.
      await supabase.realtime.setAuth();
      // Coming from another view of this event: its channel may still be closing,
      // and the client would hand that one back.
      const old = supabase.getChannels().find((c) => c.topic === `realtime:attendance:${eventId}`);
      if (old) await supabase.removeChannel(old);
      if (cancelled) return;
      channel = supabase
        .channel(`attendance:${eventId}`, { config: { private: true } })
        .on("broadcast", { event: "count" }, ({ payload }) => {
          if (typeof payload?.count === "number") applyCount(payload.count);
        })
        .on("broadcast", { event: "flags" }, () => void refetch())
        .subscribe((status) => {
          // Catch up on anything missed while (re)connecting.
          if (status === "SUBSCRIBED") void refetch();
        });
    })();

    const poll = setInterval(() => void refetch(), 15000);
    return () => {
      cancelled = true;
      setFailing(id, false);
      clearInterval(poll);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [eventId, setFlags, id]);

  return { count, bump };
}

const CODE_POLL_MS = 10_000;

/**
 * The check-in code for a screen on the projector. While check-in is open the
 * database replaces a code once it's a minute old (present_event_code); this
 * asks when that's due, and every 10 seconds, so two screens and "New code"
 * stay in step. If the connection drops, the code on screen keeps working:
 * nothing replaces it until a screen asks again.
 */
export function useRotatingCode(eventId: string, initialCode: string | null) {
  const [code, setCode] = useState(initialCode);
  useEffect(() => {
    if (!initialCode) return;
    const supabase = createClient();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      let next = CODE_POLL_MS;
      try {
        const { data } = await supabase.rpc("present_event_code", { p_event_id: eventId }).maybeSingle<{ code: string; seconds_left: number }>();
        if (stopped) return;
        if (data) {
          setCode(data.code);
          // Just after it's due (0: check-in is closed, so it isn't changing).
          if (data.seconds_left > 0) next = Math.min(next, data.seconds_left * 1000 + 250);
        }
      } catch {
        // Offline: ask again soon.
      }
      if (!stopped) timer = setTimeout(ask, next);
    };
    void ask();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [eventId, initialCode]);
  return code;
}

/** A check-in URL with this code in it. */
export const checkinUrlWith = (checkinUrl: string, code: string | null) => checkinUrl.replace(/\?code=.*$/, "") + (code ? `?code=${code}` : "");

/** The check-in QR code (opens /checkin?code=XXXXX on the public site) as a data: URL. */
export function useCheckinQr(checkinUrl: string) {
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    QRCode.toString(checkinUrl, {
      type: "svg",
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#081f40", light: "#ffffff" },
    }).then((svg) => setQr(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`));
  }, [checkinUrl]);
  return qr;
}

/** Keeps the projector laptop's screen awake while the view is open. */
export function useWakeLock() {
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    const request = () =>
      navigator.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => {});
    void request();
    const onVisible = () => document.visibilityState === "visible" && void request();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release();
    };
  }, []);
}

/** "robloxatum.vercel.app/checkin" from the full check-in URL. */
export const checkinHost = (checkinUrl: string) => checkinUrl.replace(/^https?:\/\//, "").replace(/\?code=.*$/, "");
