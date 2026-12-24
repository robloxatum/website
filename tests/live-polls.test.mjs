// Live polls: limits that match the database, the results math (share of
// voters, leader, rating average), the word cloud, and the privacy guards:
// nothing in the site reads who voted, members' screens never ask for results,
// and a quiz's answer stays off the member side. Run: npm test
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkPoll,
  maxPicksFor,
  picksHint,
  POLL_OPTION_MAX,
  POLL_OPTIONS_MAX,
  POLL_OPTIONS_MIN,
  POLL_QUESTION_MAX,
  ratingAverage,
  resultBars,
  resultsNote,
  RATING_STARS,
} from "../src/lib/live-polls.ts";
import { answerWords, CLOUD_COLORS, cloudColors, cloudFontSize, cloudOrder, hashString, seededRandom, wordCloud, wordRotation } from "../src/lib/word-cloud.ts";
import { contrastRatio } from "../src/lib/teams.ts";

const sql = readFileSync(new URL("../supabase/migrations/20261220000000_live_polls.sql", import.meta.url), "utf8");

describe("poll limits", () => {
  it("match the database", () => {
    assert.equal(POLL_QUESTION_MAX, 140);
    assert.equal(POLL_OPTION_MAX, 60);
    assert.match(sql, /event_polls_question_check\s+check \(char_length\(question\) between 1 and 140/);
    assert.match(sql, /event_poll_options_text_check\s+check \(char_length\(text\) between 1 and 60/);
    assert.match(sql, new RegExp(`v_count not between ${POLL_OPTIONS_MIN} and ${POLL_OPTIONS_MAX}`));
    assert.match(sql, /kind in \('single', 'multiple', 'rating', 'quiz'\)/);
    assert.equal(RATING_STARS, 5);
    assert.match(sql, /array\['1 star', '2 stars', '3 stars', '4 stars', '5 stars'\]/);
  });
});

const poll = (p) => ({ question: "Best map?", kind: "single", options: ["Obby", "Tycoon"], maxPicks: null, correct: null, ...p });

describe("checkPoll", () => {
  it("tidies and accepts a good poll", () => {
    const { poll: p, error } = checkPoll(poll({ question: "  Best \t map? ", options: [" Obby ", "Tycoon"] }));
    assert.equal(error, null);
    assert.equal(p.question, "Best map?");
    assert.deepEqual(p.options, ["Obby", "Tycoon"]);
  });
  it("needs 2 to 8 different options, 1 to 60 characters", () => {
    assert.notEqual(checkPoll(poll({ options: ["Only"] })).error, null);
    assert.notEqual(checkPoll(poll({ options: Array.from({ length: 9 }, (_, i) => `o${i}`) })).error, null);
    assert.equal(checkPoll(poll({ options: Array.from({ length: 8 }, (_, i) => `o${i}`) })).error, null);
    assert.notEqual(checkPoll(poll({ options: ["A", "  "] })).error, null);
    assert.notEqual(checkPoll(poll({ options: ["A", "x".repeat(61)] })).error, null);
    assert.equal(checkPoll(poll({ options: ["A", "x".repeat(60)] })).error, null);
    assert.equal(checkPoll(poll({ options: ["Same", "same"] })).error, "Each option must be different.");
  });
  it("question: 1 to 140 characters", () => {
    assert.notEqual(checkPoll(poll({ question: " " })).error, null);
    assert.notEqual(checkPoll(poll({ question: "q".repeat(141) })).error, null);
    assert.equal(checkPoll(poll({ question: "q".repeat(140) })).error, null);
  });
  it("max picks: Multiple only, 2 to the number of options", () => {
    assert.equal(checkPoll(poll({ kind: "multiple", options: ["A", "B", "C"], maxPicks: 2 })).error, null);
    assert.equal(checkPoll(poll({ kind: "multiple", options: ["A", "B", "C"], maxPicks: null })).error, null);
    assert.notEqual(checkPoll(poll({ kind: "multiple", options: ["A", "B", "C"], maxPicks: 1 })).error, null);
    assert.notEqual(checkPoll(poll({ kind: "multiple", options: ["A", "B", "C"], maxPicks: 4 })).error, null);
    assert.equal(checkPoll(poll({ kind: "single", maxPicks: 2 })).poll.maxPicks, null); // dropped, not sent
  });
  it("quiz needs a correct option; rating ignores options", () => {
    assert.equal(checkPoll(poll({ kind: "quiz" })).error, "Mark the correct option.");
    assert.notEqual(checkPoll(poll({ kind: "quiz", correct: 2 })).error, null);
    assert.equal(checkPoll(poll({ kind: "quiz", correct: 1 })).error, null);
    const rating = checkPoll(poll({ kind: "rating", options: ["junk"] }));
    assert.equal(rating.error, null);
    assert.deepEqual(rating.poll.options, []);
  });
});

const row = (position, votes, voters, extra = {}) => ({
  option_id: `o${position}`,
  option_position: position,
  option_text: `Option ${position}`,
  votes,
  voters,
  is_correct: false,
  ...extra,
});

describe("results", () => {
  it("keeps the original order and gives shares of voters", () => {
    const { bars, voters } = resultBars([row(2, 1, 4), row(1, 3, 4), row(3, 0, 4)]);
    assert.equal(voters, 4);
    assert.deepEqual(bars.map((b) => b.option_position), [1, 2, 3]);
    assert.deepEqual(bars.map((b) => b.percent), [75, 25, 0]);
    assert.deepEqual(bars.map((b) => b.leader), [true, false, false]);
  });
  it("Multiple choice can add up to more than 100%", () => {
    const { bars } = resultBars([row(1, 2, 2), row(2, 2, 2), row(3, 1, 2)]);
    assert.deepEqual(bars.map((b) => b.percent), [100, 100, 50]);
    assert.deepEqual(bars.map((b) => b.leader), [true, true, false]); // ties all lead
  });
  it("no votes: 0% and no leader", () => {
    const { bars, voters } = resultBars([row(1, 0, 0), row(2, 0, 0)]);
    assert.equal(voters, 0);
    assert.ok(bars.every((b) => b.percent === 0 && !b.leader));
  });
  it("says why there are no results yet", () => {
    const held = [row(1, null, 4), row(2, null, 4)];
    const note = (rows, status, live_results = false, revealed = false) => resultsNote(rows, { status, live_results, revealed });
    assert.equal(note(held, "open"), "Results show when voting closes.");
    assert.equal(note(held, "open", true), "Results show once 5 people have voted.");
    assert.match(note(held, "closed"), /^Fewer than 5 people voted/);
    assert.match(note(held, "open", false, true), /^Fewer than 5 people voted/); // a revealed quiz: voting is over
    assert.equal(note([row(1, 5, 5), row(2, 0, 5)], "closed"), null);
    assert.equal(ratingAverage(held), null);
    assert.ok(resultBars(held).bars.every((b) => b.percent === 0 && !b.leader));
  });
  it("rating average, one decimal", () => {
    assert.equal(ratingAverage([row(1, 0, 3), row(2, 0, 3), row(3, 0, 3), row(4, 2, 3), row(5, 1, 3)]), 4.3);
    assert.equal(ratingAverage([row(1, 0, 0), row(5, 0, 0)]), null);
  });
  it("max picks for members", () => {
    const opts = [{ id: "a", text: "A" }, { id: "b", text: "B" }, { id: "c", text: "C" }];
    assert.equal(maxPicksFor({ kind: "single", max_picks: null, options: opts }), 1);
    assert.equal(maxPicksFor({ kind: "multiple", max_picks: null, options: opts }), 3);
    assert.equal(maxPicksFor({ kind: "multiple", max_picks: 2, options: opts }), 2);
    assert.equal(picksHint({ kind: "multiple", max_picks: 2, options: opts }), "Pick up to 2.");
    assert.equal(picksHint({ kind: "multiple", max_picks: null, options: opts }), "Pick as many as you like.");
    assert.equal(picksHint({ kind: "quiz", max_picks: null, options: opts }), null);
  });
});

describe("word cloud", () => {
  it("lowercases, drops punctuation and common words, counts a word once per answer", () => {
    assert.deepEqual(answerWords("An Obby, an OBBY! with lava"), ["obby", "lava"]);
    assert.deepEqual(answerWords("Don’t stop"), ["stop"]);
    assert.deepEqual(answerWords("<b>racing</b>"), ["racing"]);
  });
  it("bigger = more common", () => {
    const cloud = wordCloud(["obby lava", "obby racing", "obby", "racing games"]);
    assert.deepEqual(cloud.map((w) => [w.word, w.count]), [["obby", 3], ["racing", 2], ["games", 1], ["lava", 1]]);
    assert.equal(cloud[0].weight, 1);
    assert.equal(cloud.at(-1).weight, 0);
    assert.deepEqual(wordCloud([]), []);
    assert.equal(wordCloud(Array.from({ length: 100 }, (_, i) => `word${i}`), 40).length, 40);
  });
  it("puts the most common word in the middle", () => {
    assert.deepEqual(cloudOrder(["a", "b", "c", "d", "e"]), ["d", "b", "a", "c", "e"]);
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

describe("votes are anonymous and results are for officers", () => {
  it("no code reads the vote or voter tables (only the functions, which return counts)", () => {
    assert.deepEqual(all.filter((f) => /["'`]poll_vot(es|ers)["'`]/.test(f.text)).map((f) => f.p), []);
  });
  it("exports and the backup don't touch polls", () => {
    for (const f of all.filter((f) => /\.csv\/route\.ts$|backup\.zip\/route\.ts$/.test(f.p))) {
      assert.doesNotMatch(f.text, /poll/i, f.p);
    }
  });
  it("member screens never ask for results, counts or the correct option", () => {
    const member = all.filter((f) => /components\/(polls\/PollCard|questions\/LiveQuestion)|\(main\)\//.test(f.p));
    assert.ok(member.some((f) => f.p.endsWith("PollCard.tsx")), "found the member poll card");
    for (const f of member) assert.doesNotMatch(f.text, /event_poll_results|correct_position|is_correct|from\(\s*["']event_poll/, f.p);
  });
  it("poll screens render plain text, never HTML", () => {
    const ui = all.filter((f) => /poll|Poll|word-cloud|answers\/AnswersClient/.test(f.p) && f.p.endsWith(".tsx"));
    assert.ok(ui.length >= 5, `found the poll screens (${ui.length})`);
    for (const f of ui) assert.doesNotMatch(f.text, /dangerouslySetInnerHTML|innerHTML/, f.p);
  });
});

describe("packed word cloud (presenter)", () => {
  it("the seeded random source repeats for the same question and differs between questions", () => {
    const a = seededRandom("question-a");
    const b = seededRandom("question-a");
    const c = seededRandom("question-b");
    const first = Array.from({ length: 50 }, () => a());
    assert.deepEqual(Array.from({ length: 50 }, () => b()), first);
    assert.notDeepEqual(Array.from({ length: 50 }, () => c()), first);
    for (const n of first) assert.ok(n >= 0 && n < 1, `in [0, 1): ${n}`);
    assert.equal(hashString("x"), hashString("x"));
  });
  it("about 30% of words stand on end, only 0 or 90 degrees, fixed per word; the top word is always across", () => {
    const words = Array.from({ length: 2000 }, (_, i) => `word${i}`);
    const turned = words.filter((w, i) => wordRotation("q1", w, i + 1) === 90).length / words.length;
    assert.ok(turned > 0.25 && turned < 0.35, `share on end: ${turned}`);
    for (const [i, w] of words.entries()) assert.ok([0, 90].includes(wordRotation("q1", w, i)));
    assert.equal(wordRotation("q1", "obby", 3), wordRotation("q1", "obby", 3));
    for (const w of words.slice(0, 50)) assert.equal(wordRotation("q1", w, 0), 0);
  });
  it("colors: club palette only, maize for the top words, then white, light blue, steel blue; readable on the background", () => {
    const words = wordCloud(["obby", "obby tycoon", "obby tycoon horror", "horror", "racing", "lava", "space", "pizza", "tower", "sim", "escape", "room", "race"]);
    const colors = cloudColors(words);
    const order = [CLOUD_COLORS.top, CLOUD_COLORS.high, CLOUD_COLORS.mid, CLOUD_COLORS.low];
    assert.equal(colors[0], CLOUD_COLORS.top);
    assert.ok(colors.every((c) => order.includes(c)), "palette only");
    // Never brighter for a rarer word; every tier is used.
    for (let i = 1; i < colors.length; i++) assert.ok(order.indexOf(colors[i]) >= order.indexOf(colors[i - 1]), `tier order at ${i}`);
    for (const c of order) assert.ok(colors.includes(c), `uses ${c}`);
    // A word tied with a maize word is maize too.
    const tied = cloudColors([{ count: 5 }, { count: 5 }, { count: 2 }, ...Array.from({ length: 17 }, () => ({ count: 1 }))]);
    assert.deepEqual(tied.slice(0, 2), [CLOUD_COLORS.top, CLOUD_COLORS.top]);
    // Everything tied: only the top tenth is maize.
    assert.equal(cloudColors(Array.from({ length: 20 }, () => ({ count: 1 }))).filter((c) => c === CLOUD_COLORS.top).length, 2);
    assert.deepEqual(cloudColors([]), []);
    for (const c of Object.values(CLOUD_COLORS)) assert.ok(contrastRatio(c, "#061525") >= 4.5, `${c} on the background`);
  });
  it("font size runs from min (rarest) to max (most common)", () => {
    assert.equal(cloudFontSize(1, 120, 20), 120);
    assert.equal(cloudFontSize(0, 120, 20), 20);
    assert.equal(cloudFontSize(0.5, 120, 20), 70);
    assert.equal(cloudFontSize(2, 120, 20), 120);
  });
});
