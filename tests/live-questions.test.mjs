// Live questions: limits and counters, and the anonymity guard: nothing in the
// site ever reads who sent an answer, and answers are only ever plain text.
// Run: npm test
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { ANSWER_MAX, answerError, cleanText, counter, projectorAnswers, QUESTION_MAX, questionError } from "../src/lib/live-questions.ts";

describe("question and answer limits", () => {
  it("match the database (140 and 50)", () => {
    const sql = readFileSync(new URL("../supabase/migrations/20261215000000_live_questions.sql", import.meta.url), "utf8");
    assert.equal(QUESTION_MAX, 140);
    assert.equal(ANSWER_MAX, 50);
    assert.match(sql, /event_questions_text_check\s+check \(char_length\(text\) between 1 and 140/);
    assert.match(sql, /question_answers_text_check\s+check \(char_length\(text\) between 1 and 50/);
  });
  it("tidies spaces", () => assert.equal(cleanText("  An \t obby  "), "An obby"));
  it("needs text", () => {
    assert.notEqual(questionError(""), null);
    assert.notEqual(answerError(""), null);
  });
  it("allows exactly the limit, not one more", () => {
    assert.equal(questionError("q".repeat(140)), null);
    assert.notEqual(questionError("q".repeat(141)), null);
    assert.equal(answerError("a".repeat(50)), null);
    assert.notEqual(answerError("a".repeat(51)), null);
  });
  it("refuses control characters", () => assert.notEqual(answerError("a\u0000b"), null));
  it("counts like the text box's maxLength", () => {
    assert.deepEqual(counter("hello", 50), { n: 5, left: 45, over: false, label: "5 / 50" });
    assert.equal(counter("😀", 50).n, 2); // UTF-16, like maxLength: never more than the database allows
    assert.equal(counter("x".repeat(51), 50).over, true);
  });
});

const src = fileURLToPath(new URL("../src/", import.meta.url));
function files(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|mjs|js)$/.test(f) ? [p] : [];
  });
}
const all = files(src).map((p) => ({ p, text: readFileSync(p, "utf8") }));

describe("projector: only answers an officer tapped Show", () => {
  const rows = [
    { id: "1", text: "shown one", shown: true, hidden: false },
    { id: "2", text: "not looked at yet", shown: false, hidden: false },
    { id: "3", text: "hidden one", shown: false, hidden: true },
    { id: "4", text: "shown two", shown: true, hidden: false },
  ];
  it("the answers on screen are the Shown ones, in order", () => {
    assert.deepEqual(projectorAnswers(rows).answers, [{ id: "1", text: "shown one" }, { id: "4", text: "shown two" }]);
  });
  it("the word cloud uses only Shown answers: never unreviewed or hidden ones", () => {
    assert.deepEqual(projectorAnswers(rows).cloud, ["shown one", "shown two"]);
  });
  it("nothing in, nothing out", () => {
    assert.deepEqual(projectorAnswers(null), { answers: [], cloud: [] });
    assert.deepEqual(projectorAnswers([{ id: "2", text: "x", shown: false, hidden: false }]), { answers: [], cloud: [] });
  });
});

describe("answers are anonymous everywhere in the site", () => {
  it("no code reads sender_id", () => {
    assert.deepEqual(all.filter((f) => /sender_id/.test(f.text)).map((f) => f.p), []);
  });
  it("no code selects from the answers table (only the functions, which never return the sender)", () => {
    assert.deepEqual(all.filter((f) => /from\(\s*["']question_answers["']/.test(f.text)).map((f) => f.p), []);
  });
  it("exports and the backup don't touch answers", () => {
    for (const f of all.filter((f) => /\.csv\/route\.ts$|backup\.zip\/route\.ts$/.test(f.p))) {
      assert.doesNotMatch(f.text, /question_answers|list_question_answers|sender/, f.p);
    }
  });
  it("questions and answers are rendered as plain text, never HTML", () => {
    const ui = all.filter((f) => /questions|LiveQuestions|answers/i.test(f.p) && f.p.endsWith(".tsx"));
    assert.ok(ui.length >= 4, `found the question screens (${ui.length})`);
    for (const f of ui) assert.doesNotMatch(f.text, /dangerouslySetInnerHTML|innerHTML/, f.p);
  });
});
