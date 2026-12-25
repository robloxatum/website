// Members pick their own team on the event page (join, switch, leave; limits, officer
// spreading and locking respected), and "Copy link" beside private server links.
import { checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, signIn, test } from "./support/fixtures";

type Overview = { teams: { id: string; name: string; members: { user_id: string }[] }[] };
const HINT = "On a phone? Copy the link, paste it into Notes, and tap it there.";
const LINK = "https://www.roblox.com/share?code=red123&type=Server";

async function officerRpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await (await clientAs(await userByUniqname(SEEDED.officer))).rpc(fn, args);
  expect(error, fn).toBeNull();
  return data;
}
const overview = async (id: string) => (await officerRpc("event_teams_overview", { p_event_id: id })) as Overview;

test("a member joins, switches and leaves a team; full and locked teams are refused; live", async ({ page }) => {
  const pat = await createUser({ fullName: "Pat Picker" });
  const quinn = await createUser({ fullName: "Quinn Quick" });
  const ev = await createEvent({ open: true });
  for (const u of [pat, quinn]) expect(await checkInAs(u, ev.code)).toBe("ok");
  await signIn(page, pat.uniqname, `/events/${ev.id}`);

  // No teams at this event: nothing about teams.
  await expect(page.getByRole("heading", { name: "Play with us" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Join a team" })).toHaveCount(0);

  // An officer sets up teams: it shows up without a reload.
  await officerRpc("set_event_team_count", { p_event_id: ev.id, p_count: 3 });
  const [red] = (await overview(ev.id)).teams;
  await officerRpc("set_event_team_max", { p_team_id: red.id, p_max: 1 });
  await officerRpc("set_event_team_link", { p_team_id: red.id, p_url: LINK });
  await expect(page.getByRole("heading", { name: "Join a team" })).toBeVisible();
  await expect(page.getByText("0 of 1 spots taken")).toBeVisible();
  await expectAccessible(page, "join a team");
  await expectLayoutOk(page, "join a team");

  await page.getByRole("button", { name: "Join Team Red" }).click();
  await expect(page.getByText("You're on Team Red.")).toBeFocused();
  const card = page.getByTestId("my-team");
  await expect(card).toContainText("You're on Team Red");
  await expect(card.getByRole("link", { name: /Join your server/ })).toHaveAttribute("href", LINK);
  await expect(card.getByText(HINT)).toBeVisible();
  await expectAccessible(page, "on a team");
  await expectLayoutOk(page, "on a team");

  // Red is full for someone else, in the page and in the database.
  const quinnClient = await clientAs(quinn);
  expect((await quinnClient.rpc("join_event_team", { p_event_id: ev.id, p_team_id: red.id })).error?.hint).toBe("full");

  // Switch.
  await page.getByText("Switch or leave team").click();
  await page.getByRole("button", { name: "Switch to Team Blue" }).click();
  await expect(card).toContainText("You're on Team Blue");
  expect((await quinnClient.rpc("join_event_team", { p_event_id: ev.id, p_team_id: red.id })).error).toBeNull();
  await expect(page.getByText("1 of 1 spots taken")).toBeVisible();
  await expect(page.getByRole("button", { name: "Switch to Team Red" })).toHaveCount(0);
  await expect(page.getByText("Quinn")).toHaveCount(0); // never who is on another team

  // Leave.
  await page.getByRole("button", { name: "Leave my team" }).click();
  const sure = page.getByRole("dialog", { name: "Leave Team Blue?" });
  await page.screenshot({ path: test.info().outputPath("leave-team.png") });
  await sure.getByRole("button", { name: "Stay" }).click();
  await expect(sure).toHaveCount(0);
  await expect(card).toContainText("You're on Team Blue");
  await page.getByRole("button", { name: "Leave my team" }).click();
  await sure.getByRole("button", { name: "Leave team" }).click();
  await expect(page.getByText("You left your team.")).toBeVisible();
  await expect(card).toHaveCount(0);

  // An officer still moves people, and it shows up live; locked: no changes.
  const blue = (await overview(ev.id)).teams[1];
  await officerRpc("move_event_team_member", { p_event_id: ev.id, p_user_id: pat.id, p_team_id: blue.id });
  await expect(card).toContainText("You're on Team Blue");
  await officerRpc("update_event_team_settings", { p_event_id: ev.id, p_locked: true });
  await expect(page.getByText("Teams are locked. Ask an officer if you need to change yours.")).toBeVisible();
  await expect(page.getByText("Switch or leave team")).toHaveCount(0);
});

test("someone who comes late picks a team on Play", async ({ page }) => {
  const pat = await createUser({ fullName: "Lee Late" });
  const ev = await createEvent({ open: true });
  expect(await checkInAs(pat, ev.code)).toBe("ok");
  await signIn(page, pat.uniqname, "/play");
  await expect(page.getByText("Waiting for the game link…")).toBeVisible();
  await officerRpc("set_event_team_count", { p_event_id: ev.id, p_count: 2 });
  await expect(page.getByRole("heading", { name: "Join a team" })).toBeVisible();
  await expectAccessible(page, "play: join a team");
  await expectLayoutOk(page, "play: join a team");
  await page.getByRole("button", { name: "Join Team Red" }).click();
  const card = page.getByTestId("my-team");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("You're on Team Red");
  await expect(page.getByText("Waiting for the game link…")).toHaveCount(0);

  // An officer moves them: the card and the picker both follow, live.
  const [, blue] = (await overview(ev.id)).teams;
  await officerRpc("move_event_team_member", { p_event_id: ev.id, p_user_id: pat.id, p_team_id: blue.id });
  await expect(card).toContainText("You're on Team Blue");
  await page.getByText("Switch or leave team").click();
  await expect(page.getByRole("button", { name: "Switch to Team Red" })).toBeVisible();
});

test("two members going for the last spot at once: one gets it", async () => {
  const ev = await createEvent({ open: true });
  const people = await Promise.all(["Al One", "Bo Two", "Cy Three", "Di Four", "Ed Five"].map((fullName) => createUser({ fullName })));
  for (const u of people) expect(await checkInAs(u, ev.code)).toBe("ok");
  await officerRpc("set_event_team_count", { p_event_id: ev.id, p_count: 2 });
  const [red] = (await overview(ev.id)).teams;
  await officerRpc("set_event_team_max", { p_team_id: red.id, p_max: 1 });
  const clients = await Promise.all(people.map((u) => clientAs(u)));
  const results = await Promise.all(clients.map((c) => c.rpc("join_event_team", { p_event_id: ev.id, p_team_id: red.id })));
  expect(results.filter((r) => !r.error)).toHaveLength(1);
  expect((await overview(ev.id)).teams[0].members).toHaveLength(1);
});

test("Copy link beside the game servers copies the private server link", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const pat = await createUser({ fullName: "Pat Picker" });
  const ev = await createEvent({ open: true });
  expect(await checkInAs(pat, ev.code)).toBe("ok");
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  const add = (label: string, url: string, position: number) => officer.from("event_game_servers").insert({ event_id: ev.id, label, url, position });
  expect((await add("Server 1", LINK, 0)).error).toBeNull();
  await signIn(page, pat.uniqname, "/play");

  await page.getByRole("button", { name: "Copy link for Server 1" }).click();
  await expect(page.getByText("Copied", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(LINK);
  await expect(page.getByText(HINT)).toBeVisible();
  await expectLayoutOk(page, "/play with Copy link");

  // Several servers: one each, one hint.
  expect((await add("A server with quite a long name", LINK.replace("red", "blue"), 1)).error).toBeNull();
  await expect(page.getByRole("button", { name: /^Copy link for/ })).toHaveCount(2);
  await expect(page.getByText(HINT)).toHaveCount(1);
  await expectAccessible(page, "/play with several servers");
  await expectLayoutOk(page, "/play with several servers");
});
