// What the projector window and officers' screens work out for themselves.
// The rules about who sees what are in the database (supabase/tests). Run: npm test
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanPairingCode, isProjectorView, parseProjectorPayload, parseProjectorStatus, projectorIsOn, projectorPollRows, spinIsOver, winnerAfterMs } from "../src/lib/projector.ts";

const base = { title: "Game Night", state: "active", started: true, over: false, checkin_open: true, code: "ABCDE", capacity: null, count: 3 };

describe("projector", () => {
  it("only takes a whole view, so a bad reply never blanks the screen", () => {
    assert.equal(parseProjectorPayload({ ...base, view: "idle", data: null }).view, "idle");
    assert.equal(parseProjectorPayload({ ...base, view: "teams", data: [] }).view, "teams");
    for (const bad of [null, undefined, "", 3, {}, { view: "idle" }, { ...base, view: "members", data: {} }, { ...base, view: "poll", data: null }]) {
      assert.equal(parseProjectorPayload(bad), null, JSON.stringify(bad));
    }
    assert.throws(() => parseProjectorStatus(null));
    assert.throws(() => parseProjectorStatus({ projector: null }));
    assert.ok(!isProjectorView("toString"));
  });
  it("knows when a projector is on", () => {
    const screen = { id: "s", paired_at: "", paired_by_name: null };
    assert.ok(!projectorIsOn({ projector: null, screens: [] }));
    assert.ok(!projectorIsOn({ projector: { window_open: false }, screens: [{ ...screen, on: false }] }));
    assert.ok(projectorIsOn({ projector: null, screens: [{ ...screen, on: false }, { ...screen, on: true }] }));
    assert.ok(projectorIsOn({ projector: { window_open: true }, screens: [] }));
  });
  it("names the winner on officers' screens only after the wheel has stopped", () => {
    for (const epic of [false, true]) {
      assert.ok(!spinIsOver({ epic, age_ms: 0 }));
      assert.ok(spinIsOver({ epic, age_ms: winnerAfterMs(epic) }), "the projector is done by then");
    }
  });
  it("reads pairing codes however they're typed", () => {
    assert.equal(cleanPairingCode(" abc-def "), "ABCDEF");
    assert.equal(cleanPairingCode(null), "");
  });
  it("turns a poll's rows into the ones the results take", () => {
    assert.deepEqual(projectorPollRows([{ position: 2, text: "B", votes: 4, voters: 6, is_correct: false }]), [
      { option_id: "2", option_position: 2, option_text: "B", votes: 4, voters: 6, is_correct: false },
    ]);
  });
});
