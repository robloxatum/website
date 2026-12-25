import "server-only";
import { headers } from "next/headers";
import { getOfficerEvent } from "@/app/(officer)/officer/data";
import { createClient } from "@/lib/supabase/server";
import type { PresenterBase } from "./types";

/**
 * What the live presenter needs from the event: its title, the check-in code,
 * QR link, count and state (officers only: RLS on every read). Null if the
 * event doesn't exist.
 */
export async function loadPresenterBase(eventId: string): Promise<PresenterBase | null> {
  const data = await getOfficerEvent(eventId);
  if (!data) return null;
  const supabase = await createClient();
  const { count } = await supabase.from("attendance").select("*", { count: "exact", head: true }).eq("event_id", eventId);
  // Prefer the configured public URL so the QR always points at production.
  const host = (await headers()).get("host");
  const base = (process.env.NEXT_PUBLIC_SITE_URL || `https://${host}`).replace(/\/$/, "");
  return {
    eventId,
    eventTitle: data.event.title,
    code: data.code,
    checkinUrl: data.code ? `${base}/checkin?code=${data.code}` : `${base}/checkin`,
    initialCount: count ?? 0,
    initialFlags: { state: data.event.state, checkin_open: data.event.checkin_open, checkin_reopened: data.event.checkin_reopened, checkin_reopened_until: data.event.checkin_reopened_until, ends_at: data.event.ends_at },
  };
}
