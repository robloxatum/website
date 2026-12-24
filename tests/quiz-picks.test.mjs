// Quiz picks: this tab only, forgotten after the answer or at sign-out.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { dropOldPicks, forgetQuizPicks, quizAnswerSeen, quizPicks, rememberQuizPicks, wasQuizAnswerSeen } from "../src/lib/quiz-picks.ts";

const storage = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k), dump: () => JSON.stringify([...m]) };
};
const use = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

describe("quiz picks", () => {
  beforeEach(() => {
    use("sessionStorage", storage());
    use("localStorage", storage());
  });
  it("kept in the tab's own storage until the answer is seen", () => {
    rememberQuizPicks("p1", ["a"]);
    rememberQuizPicks("p2", ["b"]);
    assert.deepEqual(quizPicks("p1"), ["a"]);
    assert.equal(localStorage.dump(), "[]");
    quizAnswerSeen("p1");
    assert.equal(quizPicks("p1"), null);
    assert.equal(wasQuizAnswerSeen("p1"), true);
    assert.doesNotMatch(sessionStorage.dump(), /\[\\"a\\"\]/);
    assert.deepEqual(quizPicks("p2"), ["b"]);
    assert.equal(wasQuizAnswerSeen("p2"), false);
  });
  it("signing out forgets everything, and the old saved picks go", () => {
    localStorage.setItem("live-poll-picks", '{"p0":["z"]}');
    dropOldPicks();
    assert.equal(localStorage.dump(), "[]");
    localStorage.setItem("live-poll-picks", '{"p0":["z"]}');
    rememberQuizPicks("p1", ["a"]);
    forgetQuizPicks();
    assert.equal(localStorage.dump() + sessionStorage.dump(), "[][]");
  });
  it("blocked or broken storage never throws", () => {
    sessionStorage.setItem("quiz-picks", "not json");
    assert.equal(quizPicks("p1"), null);
    const blocked = () => {
      throw new Error("blocked");
    };
    use("sessionStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    rememberQuizPicks("p1", ["a"]);
    assert.equal(quizPicks("p1"), null);
    forgetQuizPicks();
  });
});
