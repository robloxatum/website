// 23. Event teams: an officer sets up teams, randomly assigns everyone checked
//     in (balanced, officers left out by default), renames, sets each team's
//     private server link, moves and removes members, places newcomers,
//     reshuffles and locks; the owner adds someone who isn't checked in
//     straight onto a team; members see ONLY their own team (name, color,
//     teammates as "First L.", its link) on Play and Check In, live; new
//     check-ins are auto-assigned and stay balanced under load; the push says
//     the team and never carries the link.
import type { Page } from "@playwright/test";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { decrypt } from "http_ece";
import { admin, attendanceCount, checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname, type TestUser } from "./support/db";
import { expect, expectAccessible, signIn, test } from "./support/fixtures";

type Person = { user_id: string; full_name: string };
type Overview = { settings: { locked: boolean }; teams: { id: string; name: string; url: string | null; members: Person[] }[]; unassigned: Person[] };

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

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}`);
  const panel = page.getByRole("region", { name: "Teams" });
  await panel.getByLabel("Number of teams").selectOption("4");
  await panel.getByRole("button", { name: "Set up teams" }).click();
  const teams = panel.getByRole("list", { name: "Teams" });
  for (const name of ["Team Red", "Team Blue", "Team Green", "Team Yellow"]) await expect(teams.getByRole("listitem", { name, exact: true })).toBeVisible();

  // Randomly assign: 8 members into 4 teams of 2; the checked-in officer isn't placed.
  await panel.getByRole("button", { name: "Randomly assign" }).click();
  await expect(panel.getByRole("status")).toHaveText("Teams assigned.");
  await expect(teams.getByLabel("2 members")).toHaveCount(4);
  await expect(panel.getByRole("heading", { name: "Not on a team (1)" })).toBeVisible();
  let o = await overview(event.id);
  expect(sizes(o)).toEqual([2, 2, 2, 2]);
  expect(o.unassigned.map((p) => p.full_name)).toEqual(["Oscar Officer"]);

  // Rename.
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
  await teams.getByRole("listitem", { name: "Team Blue", exact: true }).getByLabel(`Move ${blueOne}`).selectOption({ label: "Team Green" });
  const green = teams.getByRole("listitem", { name: "Team Green", exact: true });
  await expect(green.getByLabel("3 members")).toBeVisible();
  await expect(green.getByText(blueOne)).toBeVisible();
  await green.getByLabel(`Move ${blueOne}`).selectOption({ label: "Remove from team" });
  await expect(panel.getByRole("heading", { name: "Not on a team (2)" })).toBeVisible();

  // Assign newcomers: only the member (officers left out), to the smallest team (Blue, now 1).
  await panel.getByRole("button", { name: "Assign newcomers (1)" }).click();
  await expect(panel.getByRole("status")).toHaveText("Placed 1 newcomer.");
  await expect(teams.getByRole("listitem", { name: "Team Blue", exact: true }).getByText(blueOne)).toBeVisible();
  expect(balanced(await overview(event.id))).toBe(true);

  // Reshuffle asks first; cancelling does nothing.
  const before = JSON.stringify((await overview(event.id)).teams.map((t) => t.members.map((m) => m.user_id).sort()));
  page.once("dialog", (d) => d.dismiss());
  await panel.getByRole("button", { name: "Reshuffle" }).click();
  await page.waitForTimeout(500);
  expect(JSON.stringify((await overview(event.id)).teams.map((t) => t.members.map((m) => m.user_id).sort()))).toBe(before);
  page.once("dialog", (d) => d.accept());
  await panel.getByRole("button", { name: "Reshuffle" }).click();
  await expect(panel.getByRole("status")).toHaveText("Teams reshuffled.");
  o = await overview(event.id);
  expect(sizes(o)).toEqual([2, 2, 2, 2]);
  expect(o.teams[0].url).toBe("https://www.roblox.com/share?code=dragons1&type=Server"); // links stay with their team

  // Lock: no reshuffle or count change; moves still work.
  await panel.getByRole("button", { name: "Lock teams" }).click();
  await expect(panel.getByRole("button", { name: "Teams locked" })).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByRole("button", { name: "Reshuffle" })).toBeDisabled();
  await expect(panel.getByLabel("Number of teams")).toBeDisabled();
  expect((await (await officerClient()).rpc("shuffle_event_teams", { p_event_id: event.id })).error?.message).toMatch(/locked/i);
  await panel.getByRole("button", { name: "Teams locked" }).click();
  await expect(panel.getByRole("button", { name: "Reshuffle" })).toBeEnabled();

  await expectAccessible(page, "officer teams panel");
  await page.screenshot({ path: testInfo.outputPath("officer-teams.png"), fullPage: true });
});

test("owner: Add to team marks someone attended and puts them on the team in one step; officers don't get the button", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "officer tools: desktop");
  const event = await createEvent({ open: true, title: "Late Arrival Night" });
  const here = await createUser({ fullName: "Iris Here" });
  expect(await checkInAs(here, event.code)).toBe("ok");
  const late = await createUser({ fullName: "Leo Latecomer", uniqname: `late${randomUUID().slice(0, 6)}` });
  await rpc("set_event_team_count", { p_event_id: event.id, p_count: 2 });

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}`);
  await expect(page.getByRole("region", { name: "Teams" }).getByRole("button", { name: "Reshuffle" }).or(page.getByRole("button", { name: "Randomly assign" }))).toBeVisible();
  await expect(page.getByRole("button", { name: "Add to team" })).toHaveCount(0);

  await signIn(page, SEEDED.owner, `/officer/events/${event.id}`);
  const panel = page.getByRole("region", { name: "Teams" });
  await panel.getByRole("button", { name: "Add to team" }).click();
  await panel.getByLabel("Search members").fill(late.uniqname);
  await panel.getByRole("button", { name: `Pick Leo Latecomer (${late.uniqname})` }).click();
  await panel.getByLabel("Team", { exact: true }).selectOption({ label: "Team Blue" });
  await expect(panel.getByText("Mark Leo L. as attended Late Arrival Night and add them to Team Blue?")).toBeVisible();
  await panel.getByRole("button", { name: "Add to team" }).click();
  await expect(panel.getByRole("status")).toHaveText("Added Leo L. to Team Blue.");
  await expect(panel.getByRole("list", { name: "Teams" }).getByRole("listitem", { name: "Team Blue", exact: true }).getByText("Leo Latecomer")).toBeVisible();
  // It's a manual attendance entry, shown as such.
  expect(await attendanceCount(event.id)).toBe(2);
  const { data } = await admin.from("attendance").select("is_manual").eq("event_id", event.id).eq("user_id", late.id).single();
  expect(data?.is_manual).toBe(true);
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
        return performance.now() - t;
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

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}`);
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
