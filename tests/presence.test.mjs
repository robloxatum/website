// Who is still at an event: wording and checked values (run: npm test).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hostLine, normalizeServerHost } from "../src/lib/game-links.ts";
import { atEvent, clock, EMPTY_PRESENCE, parsePresence, presenceError } from "../src/lib/presence.ts";
import { rollCallMessage } from "../src/lib/push/subscription.ts";

describe("presence", () => {
  it("takes only what it knows from the database", () => {
    assert.deepEqual(parsePresence(null), EMPTY_PRESENCE);
    assert.deepEqual(parsePresence({ checked_in: 3, here: 2, answered: -1, roll_call: { running: true, ends_in: 90 }, states: { a: "here", b: "nope" } }), {
      checked_in: 3,
      here: 2,
      answered: 0,
      roll_call: { running: true, ends_in: 90 },
      states: { a: "here" },
    });
  });
  it("puts people on teams unless they left or didn't answer", () => {
    assert.deepEqual(["here", "unknown", "waiting", undefined, "left", "no_answer"].map(atEvent), [true, true, true, true, false, false]);
  });
  it("counts down in minutes and seconds", () => {
    assert.deepEqual([180, 65, 4.2, 0, -3].map(clock), ["3:00", "1:05", "0:05", "0:00", "0:00"]);
  });
  it("says what went wrong", () => {
    assert.equal(presenceError({}), "No connection. Try again.");
    assert.match(presenceError({ code: "P0001", hint: "ended" }), /isn't on/);
  });
  it("the push names only the event", () => {
    assert.deepEqual(rollCallMessage({ id: "e1", title: "Game Night" }), {
      title: "Still here?",
      body: "Tap “I'm here” to stay in the teams at Game Night.",
      url: "/play",
      tag: "rollcall-e1",
    });
  });
});

describe("server host", () => {
  it("is optional, tidied and short", () => {
    assert.deepEqual(normalizeServerHost("  Sam   the Builder "), { host: "Sam the Builder" });
    assert.deepEqual(normalizeServerHost("  "), { host: null });
    assert.ok("error" in normalizeServerHost("x".repeat(41)));
  });
  it("reads right for a person and for a server's name", () => {
    assert.equal(hostLine("Sam"), "You should be in Sam's server.");
    assert.equal(hostLine("Lobby Server"), "You should be in Lobby Server.");
    assert.equal(hostLine("Server 2"), "You should be in Server 2.");
  });
});
