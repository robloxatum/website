"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

const POLL_MS = 10_000;

/** The event's check-in code, kept up to date while a check-in screen is changing it. */
export function LiveCode({ eventId, initial }: { eventId: string; initial: string | null }) {
  const [live, setLive] = useState({ from: initial, code: initial });
  // "New code" reloads the page's data: that one is newer.
  if (live.from !== initial) setLive({ from: initial, code: initial });

  useEffect(() => {
    const supabase = createClient();
    const t = setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      const { data } = await supabase.from("event_codes").select("code").eq("event_id", eventId).maybeSingle<{ code: string }>();
      if (data) setLive((s) => ({ ...s, code: data.code }));
    }, POLL_MS);
    return () => clearInterval(t);
  }, [eventId]);

  return <p className="font-display text-5xl font-extrabold tracking-[0.2em] text-maize">{live.code ?? "—"}</p>;
}
