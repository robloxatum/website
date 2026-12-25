import assert from "node:assert/strict";
import { test } from "node:test";
import { anyOverdue, watchAnswer } from "../src/lib/no-answer.ts";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("watchAnswer: overdue only while a save is unanswered for too long", async () => {
  let answer;
  const slow = watchAnswer(new Promise((resolve) => (answer = resolve)), 10);
  assert.equal(anyOverdue(), false);
  await wait(30);
  assert.equal(anyOverdue(), true);
  answer("late");
  assert.equal(await slow, "late");
  assert.equal(anyOverdue(), false);

  await assert.rejects(watchAnswer(Promise.reject(new Error("no")), 10), /no/);
  await wait(30);
  assert.equal(anyOverdue(), false);
});
