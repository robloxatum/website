// Event teams: names, colors, wording and the projector's sizing. Run: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { teamMessage } from "../src/lib/push/subscription.ts";
import {
  assignmentOf,
  contrastRatio,
  fitNames,
  gridColumns,
  isReshuffle,
  normalizeTeamName,
  parseOverview,
  TEAM_NAME_MAX,
  TEAM_PALETTE,
  teamLabel,
  TEAMS_MAX,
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
