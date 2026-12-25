"use client";

import QRCode from "qrcode";
import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { CheckinFlags } from "@/app/(officer)/officer/actions";

/**
 * The live check-in count for a projector view: a database trigger broadcasts
 * the new count on a private channel only officers can join (check-ins AND
 * removals). A slow poll keeps the count and the check-in state (`setFlags`)
 * right if the socket drops. `bump` goes up on each new check-in (for a pop).
 */
export function useCheckinLive(eventId: string, initialCount: number, setFlags: (flags: CheckinFlags) => void) {
  const [count, setCount] = useState(initialCount);
  const countRef = useRef(initialCount);
  const [bump, setBump] = useState(0);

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
      const [{ count: c }, { data: row }] = await Promise.all([
        supabase.from("attendance").select("*", { count: "exact", head: true }).eq("event_id", eventId),
        supabase.from("events").select("checkin_open, checkin_reopened, checkin_reopened_until, ends_at").eq("id", eventId).single<CheckinFlags>(),
      ]);
      if (typeof c === "number") applyCount(c);
      if (row && !cancelled) setFlags(row);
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
        .subscribe((status) => {
          // Catch up on anything missed while (re)connecting.
          if (status === "SUBSCRIBED") void refetch();
        });
    })();

    const poll = setInterval(() => void refetch(), 15000);
    return () => {
      cancelled = true;
      clearInterval(poll);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [eventId, setFlags]);

  return { count, bump };
}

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
