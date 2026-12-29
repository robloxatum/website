import { createHash } from "node:crypto";

/** What the Details form edits. Check-in being opened or closed isn't part of it. */
export type EventDetails = {
  title: string;
  location: string;
  description: string;
  starts_at: string;
  ends_at: string;
  category: string;
  capacity: number | null;
  flyer_path: string | null;
  cover_path: string | null;
  recap_url: string | null;
};

/**
 * A short fingerprint of an event's details. The form sends back the one it
 * was opened with, so a save can tell that somebody changed them meanwhile.
 */
export function eventVersion(e: EventDetails): string {
  const fields = [e.title, e.location, e.description, Date.parse(e.starts_at), Date.parse(e.ends_at), e.category, e.capacity, e.flyer_path, e.cover_path, e.recap_url];
  return createHash("sha256").update(JSON.stringify(fields)).digest("base64url").slice(0, 22);
}
