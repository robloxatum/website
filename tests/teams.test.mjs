// Event teams: names, colors, wording and the projector's sizing. Run: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { teamMessage } from "../src/lib/push/subscription.ts";
import {
  assignmentOf,
  contrastRatio,
  dontFitText,
  fitNames,
  fullTeamQuestion,
  gridColumns,
  isReshuffle,
  isTeamFull,
  normalizeTeamName,
  parseOverview,
  parseTeamMax,
  TEAM_MAX_SIZE,
  TEAM_NAME_MAX,
  TEAM_PALETTE,
  teamLabel,
  TEAMS_MAX,
  teamSizeText,
  textOn,
} from "../src/lib/teams.ts";

const migration = readFileSync(new URL("../supabase/migrations/20261221000000_event_teams.sql", import.meta.url), "utf8");

describe("palette", () => {
  it("has a name and a distinct color for each of the 16 places, the same as the database", () => {
    assert.equal(TEAM_PALETTE.length, TEAMS_MAX);
    assert.equal(new Set(TEAM_PALETTE.map((t) => t.color)).size, TEAMS_MAX);
    const names = /v_names text\[\] := array\[([^\]]+)\]/.exec(migration)[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
    const colors = /v_colors text\[\] := array\[([^\]]+)\]/.exec(migration)[1].match(/'(#[0-9a-f]{6})'/g).map((s) => s.slice(1, -1));
    assert.deepEqual(
      TEAM_PALETTE.map((t) => t.name),
      [...names, ...Array.from({ length: TEAMS_MAX - names.length }, (_, i) => `Team ${names.length + i + 1}`)],
    );
    assert.deepEqual(TEAM_PALETTE.map((t) => t.color), colors);
    assert.deepEqual(names, ["Red", "Blue", "Green", "Yellow", "Purple", "Orange", "Pink", "Teal"]);
  });

  it("text on every team color is readable (WCAG AA, 4.5:1)", () => {
    for (const { name, color } of TEAM_PALETTE) {
      assert.ok(contrastRatio(color, textOn(color)) >= 4.5, `${name} ${color}: ${contrastRatio(color, textOn(color)).toFixed(2)}`);
    }
  });
});

describe("names", () => {
  it("labels teams as Team <name>, without doubling Team", () => {
    assert.equal(teamLabel("Red"), "Team Red");
    assert.equal(teamLabel("Team 9"), "Team 9");
    assert.equal(teamLabel("team rocket"), "team rocket");
    assert.equal(teamLabel("Teamwork"), "Team Teamwork");
  });

  it("tidies and checks team names", () => {
    assert.deepEqual(normalizeTeamName("  Red   Dragons "), { name: "Red Dragons" });
    assert.ok("error" in normalizeTeamName("   "));
    assert.ok("error" in normalizeTeamName("x".repeat(TEAM_NAME_MAX + 1)));
    assert.deepEqual(normalizeTeamName("x".repeat(TEAM_NAME_MAX)), { name: "x".repeat(TEAM_NAME_MAX) });
    assert.ok("error" in normalizeTeamName("Red\u0007"));
  });
});

describe("push", () => {
  it("says the team and never carries a link", () => {
    const m = teamMessage({ id: "e1", title: "Tournament Night" }, "Team Red");
    assert.deepEqual(m, { title: "Tournament Night", body: "You're on Team Red. Open the site to join your server.", url: "/play", tag: "team-e1" });
    assert.ok(!/roblox|https?:/i.test(JSON.stringify(m)));
  });
});

describe("overview", () => {
  it("parses what the database returns, and treats anything else as no teams", () => {
    assert.deepEqual(parseOverview(null).teams, []);
    assert.equal(parseOverview({ settings: { locked: true } }).settings.locked, true);
    assert.equal(parseOverview({ settings: { locked: true } }).settings.auto_assign, false);
  });

  it("tells a reshuffle from a single move", () => {
    const team = (id, members) => ({ id, position: 0, name: id, color: "#ef4444", url: null, members: members.map((u) => ({ user_id: u })) });
    const before = assignmentOf({ teams: [team("a", ["1", "2", "3"]), team("b", ["4", "5", "6"])] });
    const moved = assignmentOf({ teams: [team("a", ["1", "2"]), team("b", ["3", "4", "5", "6"])] });
    const shuffled = assignmentOf({ teams: [team("a", ["4", "5", "3"]), team("b", ["1", "2", "6"])] });
    assert.equal(isReshuffle(before, moved), false);
    assert.equal(isReshuffle(before, shuffled), true);
    assert.equal(isReshuffle({}, shuffled), false, "first assignment isn't a reshuffle");
  });
});

describe("team limits", () => {
  const capacity = readFileSync(new URL("../supabase/migrations/20261222000000_team_capacity.sql", import.meta.url), "utf8");
  const team = (n, max_size, name = "Red") => ({ name, max_size, members: Array.from({ length: n }, (_, i) => ({ user_id: `${i}` })) });

  it("parses each team's limit and how many don't fit; anything odd is no limit / 0", () => {
    const o = parseOverview({ teams: [{ id: "a", max_size: 20, members: [] }, { id: "b", max_size: null, members: [] }, { id: "c", max_size: "9", members: [] }], dont_fit: 3 });
    assert.deepEqual(o.teams.map((t) => t.max_size), [20, null, null]);
    assert.equal(o.dont_fit, 3);
    assert.equal(parseOverview({ dont_fit: -2 }).dont_fit, 0);
    assert.equal(parseOverview({ dont_fit: "4" }).dont_fit, 0);
    assert.equal(parseOverview(null).dont_fit, 0);
  });

  it("reads a typed limit: empty is no limit, else a whole number 1–200 (same as the database)", () => {
    assert.deepEqual(parseTeamMax(""), { max: null });
    assert.deepEqual(parseTeamMax("  "), { max: null });
    assert.deepEqual(parseTeamMax(null), { max: null });
    assert.deepEqual(parseTeamMax("20"), { max: 20 });
    assert.deepEqual(parseTeamMax(" 1 "), { max: 1 });
    assert.deepEqual(parseTeamMax(200), { max: 200 });
    for (const bad of ["0", "201", "-3", "2.5", "1e2", "ten", "12abc"]) assert.ok("error" in parseTeamMax(bad), bad);
    assert.equal(TEAM_MAX_SIZE, 200);
    assert.match(capacity, /max_size between 1 and 200/);
  });

  it("shows 12/20 with a limit and 12 without; full at or over the limit", () => {
    assert.equal(teamSizeText(team(12, 20)), "12/20");
    assert.equal(teamSizeText(team(12, null)), "12");
    assert.equal(isTeamFull(team(19, 20)), false);
    assert.equal(isTeamFull(team(20, 20)), true);
    assert.equal(isTeamFull(team(22, 20)), true);
    assert.equal(isTeamFull(team(500, null)), false);
  });

  it("words the prompt and the warning", () => {
    assert.equal(fullTeamQuestion(team(20, 20)), "Red is full (20/20). Move anyway?");
    assert.equal(dontFitText(1), "1 person doesn’t fit");
    assert.equal(dontFitText(3), "3 people don’t fit");
    // The database's refusal matches the prompt's first sentence ("Red is full (20/20)").
    assert.match(capacity, /raise exception '% is full \(%\/%\)'.*hint = 'team_full'/);
  });
});

describe("projector sizing", () => {
  it("lays teams out in a sensible grid for laptops and phones", () => {
    assert.equal(gridColumns(4, 1200, 600), 2);
    assert.equal(gridColumns(2, 1200, 600), 2);
    assert.equal(gridColumns(4, 360, 700), 1, "phones: one column of wide cards");
    assert.ok(gridColumns(16, 1200, 600) >= 4);
    assert.equal(gridColumns(1, 100, 100), 1);
  });

  it("fits every name in the box", () => {
    for (const [count, w, h] of [[5, 500, 250], [20, 300, 120], [40, 300, 150], [1, 100, 40], [12, 140, 300]]) {
      const { fontSize, columns } = fitNames(count, w, h, { min: 6, charsPerName: 9 });
      const rows = Math.ceil(count / columns);
      assert.ok(rows * fontSize * 1.25 <= h + 0.001, `${count} names in ${w}×${h}: ${fontSize}px × ${columns} columns`);
      assert.ok(columns * fontSize * 9 * 0.62 + (columns - 1) * fontSize <= w + 0.001, `columns fit the width (${fontSize}px × ${columns} in ${w})`);
    }
    assert.equal(fitNames(0, 100, 100).fontSize, 44);
    // One long name in a narrow card: the width, not the height, sets the size.
    const narrow = fitNames(1, 157, 140, { max: 48, charsPerName: 8 });
    assert.equal(narrow.columns, 1);
    assert.ok(narrow.fontSize * 8 * 0.62 <= 157, `fits the width: ${narrow.fontSize}px`);
  });
});
