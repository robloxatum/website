// "RSVP with umich" signs in first, then comes back to the event with ?rsvp=1,
// which finishes the RSVP. No runtime imports: the unit tests run this file with Node.

export const RSVP_PARAM = "rsvp";

/** The event a sign-in is for, when it started from "RSVP with umich"; otherwise null. `next` is already a safe local path. */
export function rsvpEventId(next: string): string | null {
  const [path, query = ""] = next.split("#")[0].split("?");
  const id = /^\/events\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.exec(path)?.[1];
  return id && new URLSearchParams(query).get(RSVP_PARAM) === "1" ? id : null;
}
