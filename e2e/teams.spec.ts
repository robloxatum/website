// 23. Event teams: an officer sets up teams, randomly assigns everyone checked
//     in (balanced, officers left out by default), renames, sets each team's
//     private server link, moves and removes members, places newcomers,
//     reshuffles and locks; the owner adds someone who isn't checked in
//     straight onto a team; members see ONLY their own team (name, color,
//     teammates as "First L.", its link) on Play and Check In, live; new
//     check-ins are auto-assigned and stay balanced under load; the push says
//     the team and never carries the link.
import type { Locator, Page } from "@playwright/test";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { decrypt } from "http_ece";
import { admin, attendanceCount, checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname, type TestUser } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, isPhone, signIn, test } from "./support/fixtures";

type Person = { user_id: string; full_name: string; is_officer?: boolean };
type Overview = {
  settings: { locked: boolean };
  teams: { id: string; name: string; url: string | null; max_size?: number | null; members: Person[] }[];
  unassigned: Person[];
  dont_fit?: number;
};

async function officerClient() {
  return clientAs(await userByUniqname(SEEDED.officer));
}

async function overview(eventId: string): Promise<Overview> {
  const { data, error } = await (await officerClient()).rpc("event_teams_overview", { p_event_id: eventId });
  expect(error).toBeNull();
  return data as Overview;
}

const sizes = (o: Overview) => o.teams.map((t) => t.members.length);
const balanced = (o: Overview) => Math.max(...sizes(o)) - Math.min(...sizes(o)) <= 1;

async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await (await officerClient()).rpc(fn, args);
  expect(error, fn).toBeNull();
  return data;
}

const NAMES = ["Ada Lovelace", "Ben Okafor", "Cleo Park", "Dev Shah", "Eva Rossi", "Finn Murphy", "Gia Tran", "Hugo Diaz"];

/** Number of teams, Reshuffle, Lock and the switches are folded under the teams once they're drawn. */
const openOptions = (panel: Locator) => panel.getByRole("button", { name: /^Team options/ }).click();
const openTeams = (panel: Locator) => panel.getByRole("button", { name: "Open all teams" }).click();
/** Taps someone's name in `where`, then a team (or "Remove from team") in their dialog. */
async function move(page: Page, where: Locator, name: string, to: string | RegExp) {
  await where.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await page.getByRole("dialog", { name }).getByRole("button", { name: to }).click();
}

test("officer: set up, randomly assign (balanced, no officers), rename, links, move, remove, newcomers, reshuffle, lock", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "officer tools: desktop");
  const event = await createEvent({ open: true, title: "Tournament Night" });
  const members: TestUser[] = [];
  for (const name of NAMES) {
    const u = await createUser({ fullName: name });
    expect(await checkInAs(u, event.code)).toBe("ok");
    members.push(u);
  }
  expect(await checkInAs(await userByUniqname(SEEDED.officer), event.code)).toBe("ok");

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=teams`);
  const panel = page.getByRole("region", { name: "Teams" });
  await panel.getByLabel("Number of teams").selectOption("4");
  await panel.getByRole("button", { name: "Set up teams" }).click();
  const teams = panel.getByRole("list", { name: "Teams" });
  for (const name of ["Team Red", "Team Blue", "Team Green", "Team Yellow"]) await expect(teams.getByRole("listitem", { name, exact: true })).toBeVisible();

  // Randomly assign: 8 members into 4 teams of 2; the checked-in officer isn't placed.
  await panel.getByRole("button", { name: "Randomly assign" }).click();
  await expect(panel.getByRole("status")).toHaveText("Teams assigned and locked.");
  await expect(teams.getByLabel("2 members")).toHaveCount(4);
  await expect(panel.getByRole("heading", { name: "Not on a team (1)" })).toBeVisible();
  let o = await overview(event.id);
  expect(sizes(o)).toEqual([2, 2, 2, 2]);
  expect(o.unassigned.map((p) => p.full_name)).toEqual(["Oscar Officer"]);

  // Rename.
  await openTeams(panel);
  await teams.getByRole("button", { name: "Rename Team Red" }).click();
  await panel.getByLabel("Name for Team Red").fill("  Dragons ");
  await panel.getByRole("button", { name: "Save name" }).click();
  const dragons = teams.getByRole("listitem", { name: "Team Dragons", exact: true });
  await expect(dragons).toBeVisible();

  // Links: roblox.com only; a bad one is refused and nothing is saved.
  await dragons.getByRole("button", { name: "Add link for Team Dragons" }).click();
  await dragons.getByLabel("Private server link for Team Dragons").fill("https://roblox.com.evil.example/share?code=x");
  await dragons.getByRole("button", { name: "Save link" }).click();
  await expect(panel.getByRole("alert")).toHaveText("Only roblox.com links can be posted.");
  await expect(dragons.getByText("No server link yet")).toBeVisible();
  await dragons.getByRole("button", { name: "Add link for Team Dragons" }).click();
  await dragons.getByLabel("Private server link for Team Dragons").fill("www.roblox.com/share?code=dragons1&type=Server");
  await dragons.getByRole("button", { name: "Save link" }).click();
  await expect(dragons.getByRole("link", { name: "https://www.roblox.com/share?code=dragons1&type=Server" })).toBeVisible();

  // Move someone from Blue to Green, then take someone off Green.
  o = await overview(event.id);
  const blueOne = o.teams[1].members[0].full_name;
  await move(page, teams.getByRole("listitem", { name: "Team Blue", exact: true }), blueOne, /^Team Green/);
  const green = teams.getByRole("listitem", { name: "Team Green", exact: true });
  await expect(green.getByLabel("3 members")).toBeVisible();
  await expect(green.getByText(blueOne)).toBeVisible();
  await expect(panel.getByRole("status")).toHaveText(/ moved to Team Green\.$/);
  // Undo puts them back.
  await panel.getByRole("button", { name: "Undo" }).click();
  await expect(panel.getByRole("status")).toHaveText(/ is back on Team Blue\.$/);
  await expect(teams.getByRole("listitem", { name: "Team Blue", exact: true }).getByText(blueOne)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Undo" })).toHaveCount(0);
  await move(page, teams.getByRole("listitem", { name: "Team Blue", exact: true }), blueOne, /^Team Green/);
  await move(page, green, blueOne, "Remove from team");
  await expect(panel.getByRole("heading", { name: "Not on a team (2)" })).toBeVisible();

  // Assign newcomers: only the member (officers left out), to the smallest team (Blue, now 1).
  await panel.getByRole("button", { name: "Assign newcomers (1)" }).click();
  await expect(panel.getByRole("status")).toHaveText("Placed 1 newcomer.");
  await expect(teams.getByRole("listitem", { name: "Team Blue", exact: true }).getByText(blueOne)).toBeVisible();
  expect(balanced(await overview(event.id))).toBe(true);

  await page.screenshot({ path: testInfo.outputPath("teams-locked.png") });
  // Folded now they're drawn.
  await expect(panel.getByRole("button", { name: "Reshuffle" })).toBeHidden();
  await openOptions(panel);
  // The draw locked the teams: unlock to reshuffle. Reshuffle asks first; cancelling does nothing.
  await expect(panel.getByRole("button", { name: "Reshuffle" })).toBeDisabled();
  await panel.getByRole("button", { name: "Unlock teams" }).click();
  const before = JSON.stringify((await overview(event.id)).teams.map((t) => t.members.map((m) => m.user_id).sort()));
  page.once("dialog", (d) => d.dismiss());
  await panel.getByRole("button", { name: "Reshuffle" }).click();
  await page.waitForTimeout(500);
  expect(JSON.stringify((await overview(event.id)).teams.map((t) => t.members.map((m) => m.user_id).sort()))).toBe(before);
  page.once("dialog", (d) => d.accept());
  await panel.getByRole("button", { name: "Reshuffle" }).click();
  await expect(panel.getByRole("status")).toHaveText("Teams reshuffled and locked.");
  o = await overview(event.id);
  expect(sizes(o)).toEqual([2, 2, 2, 2]);
  expect(o.teams[0].url).toBe("https://www.roblox.com/share?code=dragons1&type=Server"); // links stay with their team

  // The draw locked them: no reshuffle or count change until Unlock.
  await expect(panel.getByText("Teams are locked.")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Reshuffle" })).toBeDisabled();
  await expect(panel.getByLabel("Number of teams")).toBeDisabled();
  expect((await (await officerClient()).rpc("shuffle_event_teams", { p_event_id: event.id })).error?.message).toMatch(/locked/i);
  await panel.getByRole("button", { name: "Unlock teams" }).click();
  await expect(panel.getByRole("button", { name: "Reshuffle" })).toBeEnabled();

  await expectAccessible(page, "officer teams panel");
  await page.screenshot({ path: testInfo.outputPath("officer-teams.png"), fullPage: true });
});

test("team limits: set and clear a limit (12/20), “N people don’t fit”, Move anyway?, officers spread first, auto-assign when full, projector", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "officer tools: desktop");
  const event = await createEvent({ open: true, title: "Capacity Night" });
  for (const name of NAMES) expect(await checkInAs(await createUser({ fullName: name }), event.code)).toBe("ok");
  const officers = [await createUser({ fullName: "Olive Officer", officer: true }), await createUser({ fullName: "Otto Officer", officer: true })];
  for (const o of officers) expect(await checkInAs(o, event.code)).toBe("ok");
  await rpc("set_event_team_count", { p_event_id: event.id, p_count: 3 });

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=teams`);
  const panel = page.getByRole("region", { name: "Teams" });
  const teams = panel.getByRole("list", { name: "Teams" });
  const card = (name: string) => teams.getByRole("listitem", { name: `Team ${name}`, exact: true });
  const [red, blue, green] = [card("Red"), card("Blue"), card("Green")];
  const setLimit = async (name: string, value: string) => {
    const c = card(name);
    await c.getByRole("button", { name: new RegExp(`^(Set|Edit) limit for Team ${name}$`) }).click();
    await c.getByLabel(`Max size for Team ${name}`).fill(value);
    await c.getByRole("button", { name: "Save limit" }).click();
  };

  await openTeams(panel);
  // Limits by hand: Red 2, Blue 3, Green 2 = room for 7 of the 8 members (officers not included yet).
  await expect(red.getByText("No size limit")).toBeVisible();
  await setLimit("Red", "2");
  await expect(panel.getByRole("status")).toHaveText("Team Red is limited to 2.");
  await expect(red.getByTestId("team-size")).toHaveText("0/2");
  await setLimit("Blue", "3");
  await expect(blue.getByTestId("team-size")).toHaveText("0/3");
  await setLimit("Green", "2");
  await expect(green.getByTestId("team-size")).toHaveText("0/2");
  const warning = panel.getByTestId("teams-dont-fit");
  await expect(warning).toContainText("1 person doesn’t fit.");

  // Randomly assign fills each team to its limit and no further.
  await panel.getByRole("button", { name: "Randomly assign" }).click();
  await expect(panel.getByRole("status")).toHaveText("Teams assigned and locked.");
  await expect(red.getByLabel("2 of 2 places, full")).toHaveText("2/2");
  await expect(blue.getByLabel("3 of 3 places, full")).toHaveText("3/3");
  await expect(green.getByLabel("2 of 2 places, full")).toHaveText("2/2");
  await expect(panel.getByRole("heading", { name: "Not on a team (3)" })).toBeVisible(); // 1 member + 2 officers
  await expect(warning).toContainText("1 person doesn’t fit.");
  let o = await overview(event.id);
  expect(sizes(o)).toEqual([2, 3, 2]);
  expect(o.dont_fit).toBe(1);

  // Moving into a full team asks first. Cancel: nothing moves.
  const mover = o.teams[1].members[0].full_name;
  let asked = "";
  page.once("dialog", (d) => {
    asked = d.message();
    void d.dismiss();
  });
  await move(page, blue, mover, "Team Red 2/2 full");
  await expect.poll(() => asked).toBe("Red is full (2/2). Move anyway?");
  await page.waitForTimeout(400);
  expect(sizes(await overview(event.id))).toEqual([2, 3, 2]);
  // Move anyway: Red goes over its limit, and says so.
  page.once("dialog", (d) => void d.accept());
  await move(page, blue, mover, "Team Red 2/2 full");
  await expect(red.getByLabel("3 of 2 places, over the limit")).toHaveText("3/2");
  await expect(red.getByText(mover)).toBeVisible();
  await expect(red.getByText("Limit 2 (over)")).toBeVisible();

  // Into a team with room: no question. The member left over goes to Blue (2/3).
  let dialogs = 0;
  const countDialog = (d: { dismiss: () => Promise<void> }) => {
    dialogs++;
    void d.dismiss();
  };
  page.on("dialog", countDialog);
  const waiting = (await overview(event.id)).unassigned.find((p) => !p.is_officer)!.full_name;
  await move(page, panel, waiting, "Team Blue 2/3");
  await expect(blue.getByLabel("3 of 3 places, full")).toBeVisible();
  page.off("dialog", countDialog);
  expect(dialogs).toBe(0);
  await expect(warning).toHaveCount(0); // everyone who should be placed is

  // The database refuses a move into a full team without the override (a stale page can't slip one in).
  o = await overview(event.id);
  const greenTeam = o.teams.find((t) => t.name === "Green")!;
  const { error } = await (await officerClient()).rpc("move_event_team_member", {
    p_event_id: event.id,
    p_user_id: o.teams[0].members[0].user_id,
    p_team_id: greenTeam.id,
  });
  expect(error?.hint).toBe("team_full");
  expect(error?.message).toBe("Green is full (2/2)");

  // Clear Green's limit: back to a plain count.
  await setLimit("Green", "");
  await expect(panel.getByRole("status")).toHaveText("Team Green has no limit.");
  await expect(green.getByLabel("2 members")).toHaveText("2");
  await expect(green.getByText("No size limit")).toBeVisible();

  await openOptions(panel);
  // Include officers + Reshuffle: officers go first, one per team, and count toward the limits
  // (Red 2, Blue 3, Green none → 2, 3, 5 for 10 people).
  await panel.getByRole("switch", { name: /Include officers/ }).click(); // saved first, then shown
  await expect(panel.getByRole("switch", { name: /Include officers/ })).toBeChecked();
  await panel.getByRole("button", { name: "Unlock teams" }).click();
  page.once("dialog", (d) => void d.accept());
  await panel.getByRole("button", { name: "Reshuffle" }).click();
  await expect(panel.getByRole("status")).toHaveText("Teams reshuffled and locked.");
  o = await overview(event.id);
  expect(sizes(o)).toEqual([2, 3, 5]);
  const officerTeams = o.teams.map((t) => t.members.filter((m) => m.is_officer).length);
  expect(officerTeams.reduce((a, b) => a + b, 0)).toBe(2);
  expect(Math.max(...officerTeams)).toBe(1); // never two on a team while another has none
  await expect(panel.getByRole("heading", { name: /^Not on a team/ })).toHaveCount(0);

  // Every team full, auto-assign on: a walk-in still checks in, waits unassigned, and the warning says so.
  // (No team changed, so no team broadcast: the panel's regular 15 s refresh picks it up.)
  await setLimit("Green", "5");
  await expect(green.getByLabel("5 of 5 places, full")).toBeVisible();
  await panel.getByRole("switch", { name: /Auto-assign new check-ins/ }).click(); // saved first, then shown
  await expect(panel.getByRole("switch", { name: /Auto-assign new check-ins/ })).toBeChecked();
  expect(await checkInAs(await createUser({ fullName: "Walt Walkin" }), event.code)).toBe("ok");
  await expect(panel.getByRole("heading", { name: "Not on a team (1)" })).toBeVisible({ timeout: 20_000 });
  await expect(warning).toContainText("1 person doesn’t fit.");
  expect(sizes(await overview(event.id))).toEqual([2, 3, 5]);

  await expectAccessible(page, "officer teams panel with limits");
  await page.screenshot({ path: testInfo.outputPath("officer-teams-limits.png"), fullPage: true });

  // The projector shows 2/2, 3/3, 5/5.
  await page.goto(`/officer/events/${event.id}/teams`);
  const main = page.getByRole("main");
  for (const [name, n, max] of [["Red", 2, 2], ["Blue", 3, 3], ["Green", 5, 5]] as const) {
    const projected = main.getByRole("listitem", { name: `Team ${name}: ${n} members of ${max}` });
    await expect(projected).toBeVisible();
    await expect(projected.locator("[data-team-size]")).toHaveText(`${n}/${max}`);
  }
});

test("owner: Add to team asks before going over a team's limit", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "officer tools: desktop");
  const event = await createEvent({ open: true, title: "Full House Night" });
  const here = await createUser({ fullName: "Hana Here" });
  expect(await checkInAs(here, event.code)).toBe("ok");
  const late = await createUser({ fullName: "Lars Latecomer", uniqname: `lars${randomUUID().slice(0, 6)}` });
  await rpc("set_event_team_count", { p_event_id: event.id, p_count: 2 });
  const [redTeam] = (await overview(event.id)).teams;
  await rpc("set_event_team_max", { p_team_id: redTeam.id, p_max: 1 });
  await rpc("move_event_team_member", { p_event_id: event.id, p_user_id: here.id, p_team_id: redTeam.id });

  await signIn(page, SEEDED.owner, `/officer/events/${event.id}?tab=teams`);
  const panel = page.getByRole("region", { name: "Teams" });
  await panel.getByRole("button", { name: "Add to team" }).click();
  await panel.getByLabel("Search members").fill(late.uniqname);
  await panel.getByRole("button", { name: `Pick Lars Latecomer (${late.uniqname})` }).click();
  await panel.getByLabel("Team", { exact: true }).selectOption({ label: "Team Red (1/1, full)" });
  let asked = "";
  page.once("dialog", (d) => {
    asked = d.message();
    void d.dismiss();
  });
  await panel.getByRole("button", { name: "Add to team" }).click();
  await expect.poll(() => asked).toBe("Red is full (1/1). Move anyway?");
  await page.waitForTimeout(400);
  expect(await attendanceCount(event.id)).toBe(1); // nothing recorded
  page.once("dialog", (d) => void d.accept());
  await panel.getByRole("button", { name: "Add to team" }).click();
  await expect(panel.getByRole("status")).toHaveText("Added Lars L. to Team Red.");
  await expect(panel.getByRole("list", { name: "Teams" }).getByRole("listitem", { name: "Team Red", exact: true }).getByLabel("2 of 1 places, over the limit")).toBeVisible();
  expect(await attendanceCount(event.id)).toBe(2);
});

test("owner: Add to team marks someone attended and puts them on the team in one step; officers don't get the button", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "officer tools: desktop");
  const event = await createEvent({ open: true, title: "Late Arrival Night" });
  const here = await createUser({ fullName: "Iris Here" });
  expect(await checkInAs(here, event.code)).toBe("ok");
  const late = await createUser({ fullName: "Leo Latecomer", uniqname: `late${randomUUID().slice(0, 6)}` });
  await rpc("set_event_team_count", { p_event_id: event.id, p_count: 2 });

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=teams`);
  await expect(page.getByRole("region", { name: "Teams" }).getByRole("button", { name: "Reshuffle" }).or(page.getByRole("button", { name: "Randomly assign" }))).toBeVisible();
  await expect(page.getByRole("button", { name: "Add to team" })).toHaveCount(0);

  await signIn(page, SEEDED.owner, `/officer/events/${event.id}?tab=teams`);
  const panel = page.getByRole("region", { name: "Teams" });
  await panel.getByRole("button", { name: "Add to team" }).click();
  await panel.getByLabel("Search members").fill(late.uniqname);
  await panel.getByRole("button", { name: `Pick Leo Latecomer (${late.uniqname})` }).click();
  await panel.getByLabel("Team", { exact: true }).selectOption({ label: "Team Blue" });
  await expect(panel.getByText("Mark Leo L. as attended Late Arrival Night and add them to Team Blue?")).toBeVisible();
  await panel.getByRole("button", { name: "Add to team" }).click();
  await expect(panel.getByRole("status")).toHaveText("Added Leo L. to Team Blue.");
  await openTeams(panel);
  await expect(panel.getByRole("list", { name: "Teams" }).getByRole("listitem", { name: "Team Blue", exact: true }).getByText("Leo Latecomer")).toBeVisible();
  // It's a manual attendance entry, shown as such.
  expect(await attendanceCount(event.id)).toBe(2);
  const { data } = await admin.from("attendance").select("is_manual").eq("event_id", event.id).eq("user_id", late.id).single();
  expect(data?.is_manual).toBe(true);
  await page.getByRole("navigation", { name: "Event sections" }).getByRole("link", { name: /Attendance/ }).click();
  await expect(page.getByRole("row", { name: /Leo Latecomer/ }).getByText("Added manually")).toBeVisible();
});

test("members see only their own team, its link and teammates, on Play and Check In, live", async ({ page, browser }) => {
  const event = await createEvent({ open: true, title: "Team Showdown" });
  const people: TestUser[] = [];
  for (const name of NAMES.slice(0, 6)) {
    const u = await createUser({ fullName: name });
    expect(await checkInAs(u, event.code)).toBe("ok");
    people.push(u);
  }
  await rpc("set_event_team_count", { p_event_id: event.id, p_count: 2 });
  await rpc("shuffle_event_teams", { p_event_id: event.id });
  let o = await overview(event.id);
  await rpc("set_event_team_link", { p_team_id: o.teams[0].id, p_url: "https://www.roblox.com/share?code=redlink777&type=Server" });
  await rpc("set_event_team_link", { p_team_id: o.teams[1].id, p_url: "https://www.roblox.com/share?code=bluelink888&type=Server" });
  const red = o.teams[0];
  const blue = o.teams[1];
  const me = people.find((p) => p.id === red.members[0].user_id)!;
  const short = (full: string) => `${full.split(" ")[0]} ${full.split(" ")[1][0]}.`;

  await signIn(page, me, "/play");
  const card = page.getByRole("region", { name: "Your team: Team Red" });
  await expect(card.getByRole("heading", { name: "You're on Team Red" })).toBeVisible();
  const join = card.getByRole("link", { name: "Join your server" });
  await expect(join).toHaveAttribute("href", "https://www.roblox.com/share?code=redlink777&type=Server");
  await expect(join).toHaveAttribute("target", "_blank");
  const mates = card.getByRole("list", { name: "Your teammates" });
  for (const m of red.members.filter((m) => m.user_id !== me.id)) await expect(mates.getByText(short(m.full_name), { exact: true })).toBeVisible();
  await expect(mates.getByRole("listitem")).toHaveCount(red.members.length - 1);
  // Nothing of the other team: not its link, not its members.
  const html = await page.content();
  expect(html).not.toContain("bluelink888");
  for (const m of blue.members) expect(html).not.toContain(short(m.full_name));
  await expectAccessible(page, "/play team card");

  // Check In shows it too.
  await page.goto("/checkin");
  await expect(page.getByRole("region", { name: "Your team: Team Red" })).toBeVisible();

  // Live: moved to Blue, the card follows without a reload.
  await rpc("move_event_team_member", { p_event_id: event.id, p_user_id: me.id, p_team_id: blue.id });
  const blueCard = page.getByRole("region", { name: "Your team: Team Blue" });
  await expect(blueCard).toBeVisible();
  await expect(blueCard.getByRole("link", { name: "Join your server" })).toHaveAttribute("href", "https://www.roblox.com/share?code=bluelink888&type=Server");
  expect(await page.content()).not.toContain("redlink777");

  // No link yet: "Your server link is coming".
  await rpc("set_event_team_link", { p_team_id: blue.id, p_url: "" });
  await expect(blueCard.getByText("Your server link is coming")).toBeVisible();
  await expect(blueCard.getByRole("link", { name: "Join your server" })).toHaveCount(0);

  // A member on the other team sees theirs, on a second device, live as it's renamed.
  o = await overview(event.id);
  const other = people.find((p) => p.id === o.teams[0].members[0].user_id)!;
  const page2 = await browser.newPage();
  await signIn(page2, other, "/play");
  await expect(page2.getByRole("region", { name: "Your team: Team Red" })).toBeVisible();
  await rpc("rename_event_team", { p_team_id: red.id, p_name: "Phoenix" });
  await expect(page2.getByRole("region", { name: "Your team: Team Phoenix" })).toBeVisible();
  expect(await page2.content()).not.toContain("bluelink888");

  // Taken off the team: the card goes away.
  await rpc("move_event_team_member", { p_event_id: event.id, p_user_id: other.id, p_team_id: null });
  await expect(page2.getByTestId("my-team")).toHaveCount(0);
  await page2.close();
});

test("Play: on a team, the team card replaces the event's Game servers card; not on a team, it's there as before; live both ways", async ({ page, browser }) => {
  const event = await createEvent({ open: true, title: "Server Swap Night" });
  const { error } = await admin
    .from("event_game_servers")
    .insert({ event_id: event.id, url: "https://www.roblox.com/share?code=eventwide999&type=Server", label: "Server 1", position: 0, is_full: false });
  expect(error).toBeNull();
  const people: TestUser[] = [];
  for (const name of NAMES.slice(0, 4)) {
    const u = await createUser({ fullName: name });
    expect(await checkInAs(u, event.code)).toBe("ok");
    people.push(u);
  }
  await rpc("set_event_team_count", { p_event_id: event.id, p_count: 2 });
  await rpc("shuffle_event_teams", { p_event_id: event.id });
  const [teamed, loner] = people;
  await rpc("move_event_team_member", { p_event_id: event.id, p_user_id: loner.id, p_team_id: null });
  const o = await overview(event.id);

  const servers = (p: Page) => p.getByTestId("event-servers");
  const eventJoin = (p: Page) => p.locator('a[href*="eventwide999"]');

  // On a team: the team card, and no Game servers card, from the first HTML on (no flash).
  await signIn(page, teamed, "/play");
  await expect(page.getByTestId("my-team")).toBeVisible();
  await expect(servers(page)).toHaveCount(0);
  await expect(eventJoin(page)).toHaveCount(0);
  expect(await (await page.request.get("/play")).text()).not.toContain('data-testid="event-servers"');

  // Not on a team: the Game servers card as before, and no team card.
  const page2 = await browser.newPage();
  await signIn(page2, loner, "/play");
  await expect(servers(page2)).toBeVisible();
  await expect(servers(page2)).toContainText("Server Swap Night");
  await expect(eventJoin(page2)).toBeVisible();
  await expect(page2.getByTestId("my-team")).toHaveCount(0);
  expect(await (await page2.request.get("/play")).text()).toContain('data-testid="event-servers"');

  // Live: the loner is put on a team (their card swaps), the teamed member taken off (theirs comes back).
  await rpc("move_event_team_member", { p_event_id: event.id, p_user_id: loner.id, p_team_id: o.teams[1].id });
  await expect(page2.getByTestId("my-team")).toBeVisible();
  await expect(servers(page2)).toHaveCount(0);
  await rpc("move_event_team_member", { p_event_id: event.id, p_user_id: teamed.id, p_team_id: null });
  await expect(page.getByTestId("my-team")).toHaveCount(0);
  await expect(servers(page)).toBeVisible();
  await expect(eventJoin(page)).toBeVisible();
  await page2.close();
});

test("auto-assign: 30 people checking in at once stay balanced, and check-in stays fast", async ({}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "database load test: once");
  test.setTimeout(180_000);
  const plain = await createEvent({ open: true, title: "Rush Night (no teams)" });
  const teamed = await createEvent({ open: true, title: "Rush Night (teams)" });
  await rpc("set_event_team_count", { p_event_id: teamed.id, p_count: 6 });
  await rpc("update_event_team_settings", { p_event_id: teamed.id, p_auto_assign: true });
  const users = await Promise.all(Array.from({ length: 30 }, (_, i) => createUser({ fullName: `Rush Player${i}` })));
  const clients = await Promise.all(users.map((u) => clientAs(u)));

  const burst = async (code: string) => {
    const times = await Promise.all(
      clients.map(async (c) => {
        const t = performance.now();
        const { data, error } = await c.rpc("check_in", { p_code: code });
        expect(error).toBeNull();
        expect((data as { status: string }).status).toBe("ok");
        const ms = performance.now() - t;
        // As the site does right after a check-in: places whoever check_in() didn't wait to place.
        expect((await c.rpc("place_me_on_team", { p_event_id: (data as { event: { id: string } }).event.id })).error).toBeNull();
        return ms;
      }),
    );
    return times.sort((a, b) => a - b)[Math.floor(times.length / 2)];
  };
  const plainMedian = await burst(plain.code);
  const teamedMedian = await burst(teamed.code);
  testInfo.annotations.push({ type: "check-in median", description: `no teams ${plainMedian.toFixed(0)} ms, auto-assign ${teamedMedian.toFixed(0)} ms` });

  const o = await overview(teamed.id);
  expect(o.unassigned).toEqual([]);
  expect(sizes(o).reduce((a, b) => a + b, 0)).toBe(30);
  expect(sizes(o)).toEqual([5, 5, 5, 5, 5, 5]);
  // Not noticeably slower: well under half a second more at the median.
  expect(teamedMedian).toBeLessThan(plainMedian + 500);
});

/** A phone's push keys (see push.spec.ts). */
function device() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16).toString("base64url");
  return { endpoint: `https://fcm.googleapis.com/fcm/send/e2e-team-${randomUUID()}`, p256dh: ecdh.getPublicKey().toString("base64url"), auth, ecdh };
}
type Device = ReturnType<typeof device>;
async function received(d: Device) {
  const res = await fetch(`http://127.0.0.1:3298/received?path=${encodeURIComponent(new URL(d.endpoint).pathname)}`);
  const list = (await res.json()) as { headers: IncomingMessage["headers"]; body: string }[];
  return list.map((r) => ({ raw: Buffer.from(r.body, "base64"), msg: JSON.parse(decrypt(Buffer.from(r.body, "base64"), { version: "aes128gcm", privateKey: d.ecdh, authSecret: d.auth }).toString()) }));
}

test("on a phone, 25 people on 5 teams are a short list; tapping someone moves them or marks them left", async ({ page }, testInfo) => {
  const event = await createEvent({ open: true, title: "Short List Night" });
  for (let i = 0; i < 25; i++) expect(await checkInAs(await createUser({ fullName: `Person Number${String(i).padStart(2, "0")}` }), event.code)).toBe("ok");
  await rpc("set_event_team_count", { p_event_id: event.id, p_count: 5 });
  await rpc("shuffle_event_teams", { p_event_id: event.id });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=teams`);
  const panel = page.getByRole("region", { name: "Teams" });
  const card = (n: string) => panel.getByRole("list", { name: "Teams" }).getByRole("listitem", { name: `Team ${n}`, exact: true });
  await expect(card("Red").getByRole("button", { name: /^Team Red/ })).toHaveAttribute("aria-expanded", "false");
  await expect(panel.getByText(/^Person Number/).filter({ visible: true })).toHaveCount(0);
  if (isPhone(page)) expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThan(2000);
  await page.screenshot({ path: testInfo.outputPath("teams-closed.png"), fullPage: true });

  await card("Red").getByRole("button", { name: /^Team Red/ }).click();
  await expect(card("Red").getByRole("button", { name: /^Person Number/ })).toHaveCount(5);
  await expect(card("Blue").getByRole("button", { name: /^Person/ }).filter({ visible: true })).toHaveCount(0);
  const red = (await overview(event.id)).teams[0].members.map((m) => m.full_name);

  // By keyboard; Escape changes nothing and focus goes back to the person.
  const first = card("Red").getByRole("button", { name: red[0] });
  await first.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: red[0] });
  await expect(dialog.getByText("On Team Red")).toBeVisible();
  await expect(dialog.getByRole("button", { name: /^Team/ })).toHaveCount(4);
  await expectAccessible(page, "a person's dialog");
  await page.screenshot({ path: testInfo.outputPath("person.png") });
  await page.keyboard.press("Escape");
  await expect(first).toBeFocused();
  await move(page, card("Red"), red[0], /^Team Blue/);
  await expect(dialog).toHaveCount(0);
  await expect(card("Blue").getByLabel("6 members")).toBeVisible();

  // Left: off the team, and the dialog says so.
  await card("Red").getByRole("button", { name: red[1] }).click();
  const second = page.getByRole("dialog", { name: red[1] });
  await second.getByRole("button", { name: /^Left:/ }).click();
  await expect(second.getByText("Left the event")).toBeVisible();
  await expect(second.getByRole("group", { name: /^Move/ })).toHaveCount(0);
  await second.getByRole("button", { name: "Close" }).click();
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY"); // focus isn't lost with the row
  await expect(card("Red").getByLabel("3 members")).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Left (1)" })).toBeVisible();
  await expectAccessible(page, "teams, one open");
  await expectLayoutOk(page, "teams, one open");
});

test("push: “You're on Team …” to members who want it, never with the link", async ({ page }: { page: Page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "push: once");
  const event = await createEvent({ open: true, title: "Push Teams Night" });
  const [wants, optedOut] = await Promise.all([createUser({ fullName: "Pia Push" }), createUser({ fullName: "Otto Out" })]);
  for (const u of [wants, optedOut]) expect(await checkInAs(u, event.code)).toBe("ok");
  const d = { wants: device(), optedOut: device() };
  for (const [u, dev, game_links] of [[wants, d.wants, true], [optedOut, d.optedOut, false]] as const) {
    expect((await admin.from("push_subscriptions").insert({ user_id: u.id, endpoint: dev.endpoint, p256dh: dev.p256dh, auth: dev.auth, game_links })).error).toBeNull();
  }
  await rpc("set_event_team_count", { p_event_id: event.id, p_count: 2 });
  await rpc("set_event_team_link", { p_team_id: (await overview(event.id)).teams[0].id, p_url: "https://www.roblox.com/share?code=secretcode999" });
  await rpc("set_event_team_link", { p_team_id: (await overview(event.id)).teams[1].id, p_url: "https://www.roblox.com/share?code=secretcode999" });

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=teams`);
  await page.getByRole("region", { name: "Teams" }).getByRole("button", { name: "Randomly assign" }).click();
  await expect.poll(async () => (await received(d.wants)).length).toBe(1);
  const team = (await overview(event.id)).teams.find((t) => t.members.some((m) => m.user_id === wants.id))!;
  const [{ raw, msg }] = await received(d.wants);
  expect(msg).toEqual({
    title: "Push Teams Night",
    body: `You're on Team ${team.name}. Open the site to join your server.`,
    url: "/play",
    tag: `team-${event.id}`,
  });
  expect(raw.includes(Buffer.from("secretcode999"))).toBe(false);
  expect(JSON.stringify(msg)).not.toContain("roblox");
  await page.waitForTimeout(1000);
  expect(await received(d.optedOut)).toEqual([]);
  await admin.from("push_subscriptions").delete().like("endpoint", "%/e2e-team-%");
});

test("push: “Still here?” when a roll call starts, not to who left or opted out", async ({ page }: { page: Page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "push: once");
  const event = await createEvent({ open: true, title: "Push Roll Call" });
  const people = await Promise.all(["Wanda Wants", "Lee Left", "Otto Out"].map((fullName) => createUser({ fullName })));
  const devices = people.map(() => device());
  for (const [i, u] of people.entries()) {
    expect(await checkInAs(u, event.code)).toBe("ok");
    const { endpoint, p256dh, auth } = devices[i];
    expect((await admin.from("push_subscriptions").insert({ user_id: u.id, endpoint, p256dh, auth, game_links: i !== 2 })).error).toBeNull();
  }
  await rpc("set_event_presence", { p_event_id: event.id, p_user_id: people[1].id, p_status: "left" });

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=teams`);
  await page.getByRole("region", { name: "Teams" }).getByRole("button", { name: "Roll call" }).click();
  await expect.poll(async () => (await received(devices[0])).map((r) => r.msg)).toEqual([
    { title: "Still here?", body: "Tap “I'm here” to stay in the teams at Push Roll Call.", url: "/play", tag: `rollcall-${event.id}` },
  ]);
  await page.waitForTimeout(1000);
  expect([await received(devices[1]), await received(devices[2])]).toEqual([[], []]);
  await admin.from("push_subscriptions").delete().like("endpoint", "%/e2e-team-%");
});
