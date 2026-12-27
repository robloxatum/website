import assert from "node:assert/strict";
import { it } from "node:test";
import { rsvpEventId } from "../src/lib/rsvp.ts";

const id = "0b2c3d4e-1111-4222-8333-444455556666";

it("knows a sign-in that started from RSVP, and nothing else", () => {
  assert.equal(rsvpEventId(`/events/${id}?rsvp=1`), id);
  assert.equal(rsvpEventId(`/events/${id}?a=b&rsvp=1#top`), id);
  for (const next of ["/", `/events/${id}`, `/events/${id}?rsvp=0`, "/events/not-an-id?rsvp=1", `/officer/events/${id}?rsvp=1`, `/events/${id}/x?rsvp=1`]) assert.equal(rsvpEventId(next), null, next);
});
