// What the projector window and officers' screens work out for themselves.
// The rules about who sees what are in the database (supabase/tests). Run: npm test
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanPairingCode, isProjectorView, parseProjectorPayload, parseProjectorStatus, projectorIsOn, projectorPollRows, spinIsOver, timerEnd, timerSeconds, timerText, winnerAfterMs } from "../src/lib/projector.ts";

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
  it("reads the timer, and does without one it can't read", () => {
    const timer = { running: true, left_ms: -20, big: true, muted: false };
    assert.deepEqual(parseProjectorPayload({ ...base, view: "idle", data: null, timer }).timer, timer);
    for (const none of [undefined, null, 5, {}, { left_ms: "5" }]) assert.equal(parseProjectorPayload({ ...base, view: "idle", data: null, timer: none }).timer, null);
    assert.equal(parseProjectorStatus({ projector: { view: "idle" }, screens: [] }).projector.timer, null);
  });
  it("writes the time left, up to the last moment", () => {
    for (const [ms, text] of [[300_000, "5:00"], [299_001, "5:00"], [299_000, "4:59"], [1, "0:01"], [0, "0:00"], [-5000, "0:00"], [3_600_000, "1:00:00"], [3_723_000, "1:02:03"]]) assert.equal(timerText(ms), text);
  });
  it("takes a typed time from 5 seconds to 3 hours", () => {
    for (const [m, s, total] of [["2", "30", 150], ["", "45", 45], [" 7 ", "", 420], ["0", "90", 90], ["180", "", 10_800], ["", "5", 5]]) assert.equal(timerSeconds(m, s), total);
    for (const [m, s] of [["", ""], ["0", "4"], ["180", "1"], ["-1", ""], ["1.5", ""], ["abc", ""], ["1e2", ""]]) assert.equal(timerSeconds(m, s), null, `${m}:${s}`);
  });
  it("isn't moved by slow replies, only by real changes", () => {
    assert.equal(timerEnd(null, 60_000, 1000), 61_000);
    assert.equal(timerEnd(61_000, 57_400, 4000), 61_000, "a slow reply");
    assert.equal(timerEnd(61_400, 57_000, 4000), 61_000, "a quicker one is closer");
    assert.equal(timerEnd(61_000, 117_000, 4000), 121_000, "a minute more");
  });
});
