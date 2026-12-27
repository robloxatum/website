// 35. Who is still at an event. Roll call: members get "Still here?" on Play,
//     the officer sees the count live, and teams then use only people who
//     answered. Officers mark people Here or Left, members tap "I'm leaving";
//     Left takes them off their team, and everything can be undone. Attendance
//     never changes. Also: whose server a game link opens.
import type { Page } from "@playwright/test";
import { admin, attendanceCount, checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname, type TestUser } from "./support/db";
import { expect, expectAccessible, isPhone, signIn, test } from "./support/fixtures";

const LINK = "https://www.roblox.com/share?code=presence123&type=Server";

/** A screenshot once the animations are over. */
async function shot(page: Page, path: string) {
  await page.waitForTimeout(900);
  await page.screenshot({ path });
}

async function officerRpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await (await clientAs(await userByUniqname(SEEDED.officer))).rpc(fn, args);
  expect(error, fn).toBeNull();
  return data;
}
/** The event with these people checked in an hour ago (before any roll call). */
async function eventWith(names: string[], title: string) {
  const event = await createEvent({ open: true, title });
  const people: TestUser[] = [];
  for (const fullName of names) {
    const u = await createUser({ fullName });
    expect(await checkInAs(u, event.code)).toBe("ok");
    people.push(u);
  }
  return { event, people };
}
const onTeams = async (eventId: string) =>
  ((await admin.from("event_team_members").select("user_id").eq("event_id", eventId)).data ?? []).map((m) => m.user_id as string).sort();

test("roll call: the popup, the live count, and a draw with only who answered", async ({ page, browser }, testInfo) => {
  test.slow();
  const { event, people } = await eventWith(["Ada Lovelace", "Ben Okafor", "Cleo Park"], "Tournament Night");
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=teams`);
  const panel = page.getByRole("region", { name: "Teams" });
  await expect(panel.getByTestId("here-count")).toHaveText("3 here / 3 checked in");
  await panel.getByLabel("Number of teams").selectOption("2");
  await panel.getByRole("button", { name: "Set up teams" }).click();
  await expect(panel.getByRole("list", { name: "Teams" })).toBeVisible();

  const member = await browser.newContext({ ...testInfo.project.use });
  const play = await member.newPage();
  await signIn(play, people[0], "/play");
  await expect(play.getByRole("button", { name: "I'm leaving" })).toBeVisible();

  await expect(panel.getByLabel("Runs for")).toHaveValue("3");
  await panel.getByRole("button", { name: "Roll call" }).click();
  await expect(panel.getByTestId("roll-call-count")).toContainText("0 answered, 3 to go");
  await expect(panel.getByRole("button", { name: "Randomly assign" })).toBeDisabled();

  // Live, without a reload.
  const popup = play.getByRole("dialog", { name: "Still here?" });
  await expect(popup).toBeVisible();
  await expect(popup.getByRole("button", { name: "I'm here" })).toBeFocused();
  await expectAccessible(play, "roll call popup");
  await shot(play, testInfo.outputPath("popup.png"));
  await popup.getByRole("button", { name: "I'm here" }).click();
  await expect(popup.getByText("Got it, you're here.")).toBeVisible();
  await popup.getByRole("button", { name: "Done" }).click();
  await expect(popup).toBeHidden();
  await expect(panel.getByTestId("roll-call-count")).toContainText("1 answered, 2 to go");
  await expectAccessible(page, "roll call running");
  await panel.getByTestId("here-count").scrollIntoViewIfNeeded();
  await shot(page, testInfo.outputPath("running.png"));

  await panel.getByRole("button", { name: "End roll call" }).click();
  await expect(panel.getByTestId("roll-call-result")).toContainText("2 didn't answer");
  await expect(panel.getByTestId("here-count")).toHaveText("1 here / 3 checked in");
  await expect(panel.getByRole("heading", { name: "Didn't answer the roll call (2)" })).toBeVisible();
  await expectAccessible(page, "roll call done");
  await shot(page, testInfo.outputPath("done.png"));

  await panel.getByRole("button", { name: "Randomly assign" }).click();
  await expect(panel.getByText("Teams assigned and locked.")).toBeVisible();
  expect(await onTeams(event.id)).toEqual([people[0].id]);

  // An officer vouches for one; the other is marked as left with one tap.
  await panel.getByRole("button", { name: /^Ben Okafor/ }).click();
  const person = page.getByRole("dialog", { name: /^Ben Okafor/ });
  await person.getByRole("button", { name: /^Here: Ben Okafor/ }).click();
  await expect(person.getByRole("button", { name: /^Here: Ben Okafor/ })).toHaveAttribute("aria-pressed", "true");
  await person.getByRole("button", { name: "Close" }).click();
  await panel.getByRole("button", { name: "Assign newcomers (1)" }).click();
  await expect.poll(() => onTeams(event.id)).toEqual([people[0].id, people[1].id].sort());
  page.once("dialog", (d) => void d.accept());
  await panel.getByRole("button", { name: "Mark 1 as left" }).click();
  await expect(panel.getByRole("heading", { name: "Left (1)" })).toBeVisible();
  await expect(panel.getByTestId("here-count")).toHaveText("2 here / 3 checked in");
  await page.waitForTimeout(900);
  await panel.screenshot({ path: testInfo.outputPath("teams.png") });
  expect(await attendanceCount(event.id)).toBe(3);
  await member.close();
});

test("I'm leaving, and back; Not now and a missed roll call leave a way to answer", async ({ page }, testInfo) => {
  const { event, people } = await eventWith(["Dev Shah", "Eva Rossi"], "Leaving Night");
  await officerRpc("set_event_team_count", { p_event_id: event.id, p_count: 2 });
  await officerRpc("shuffle_event_teams", { p_event_id: event.id });
  await signIn(page, people[0], "/play");
  const team = page.getByTestId("my-team");
  await expect(team).toBeVisible();
  const label = await team.getAttribute("aria-label");

  await page.getByRole("button", { name: "I'm leaving" }).click();
  const confirm = page.getByRole("dialog", { name: "Leaving the event?" });
  await expect(confirm).toContainText("Your attendance still counts");
  await confirm.getByRole("button", { name: "I'm leaving" }).click();
  await expect(page.getByText("Thanks for coming!")).toBeFocused();
  await expect(team).toBeHidden();
  expect(await onTeams(event.id)).toEqual([people[1].id]);
  expect(await attendanceCount(event.id)).toBe(2);
  await expectAccessible(page, "play, left");
  await shot(page, testInfo.outputPath("left.png"));

  await page.getByRole("button", { name: "I'm back" }).click();
  await expect(team).toHaveAttribute("aria-label", label!);
  await expect(page.getByRole("button", { name: "I'm leaving" })).toBeVisible();

  // A new roll call asks again, whatever they said before it.
  await officerRpc("start_roll_call", { p_event_id: event.id });
  const popup = page.getByRole("dialog", { name: "Still here?" });
  await expect(popup).toBeVisible();
  await popup.getByRole("button", { name: "Not now" }).click();
  await expect(popup).toBeHidden();
  await expect(page.getByText("Roll call: are you still here?")).toBeVisible();
  await officerRpc("end_roll_call", { p_event_id: event.id });
  await expect(page.getByText(/You missed the roll call/)).toBeVisible();
  await page.getByRole("button", { name: "I'm here" }).click();
  await expect(page.getByText("You're marked as here.")).toBeVisible();
});

test("attendance list: Here and Left, undone with a second tap", async ({ page }, testInfo) => {
  const { event, people } = await eventWith(["Finn Murphy", "Gia Tran"], "Marking Night");
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=attendance`);
  // Phones: a list, with both buttons always on screen.
  const table = isPhone(page) ? page.getByRole("list", { name: "Attendance" }) : page.getByRole("region", { name: "Attendance table" });
  const left = table.getByRole("button", { name: /^Left: Finn Murphy/ });
  await left.click();
  await expect(left).toHaveAttribute("aria-pressed", "true");
  // On a phone too, the name shows beside the buttons.
  await expect(table.getByText("Finn Murphy", { exact: true })).toBeInViewport({ ratio: 0.9 });
  const member = await clientAs(people[0]);
  expect((await member.rpc("my_event_presence")).data).toMatchObject([{ event_id: event.id, state: "left" }]);
  await expectAccessible(page, "attendance, someone left");
  await shot(page, testInfo.outputPath("attendance.png"));
  await left.click();
  await expect(left).toHaveAttribute("aria-pressed", "false");
  expect((await member.rpc("my_event_presence")).data).toMatchObject([{ event_id: event.id, state: "unknown" }]);
  expect(await attendanceCount(event.id)).toBe(2);
});

test("server host: set on a game link and a team link, shown to who is checked in", async ({ page, browser }, testInfo) => {
  const { event, people } = await eventWith(["Hugo Diaz"], "Host Night");
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=checkin`);
  await page.getByRole("button", { name: "Post a link" }).click();
  await page.getByLabel("Roblox private server link").fill(LINK);
  await page.getByLabel(/^Server host/).fill("BuilderSam");
  await shot(page, testInfo.outputPath("host-form.png"));
  await page.getByRole("button", { name: "Add server" }).click();
  await expect(page.getByText("Host: BuilderSam")).toBeVisible();

  const context = await browser.newContext({ ...testInfo.project.use });
  const play = await context.newPage();
  await signIn(play, people[0], "/play");
  await expect(play.getByText("You should be in BuilderSam's server. Don't see your group? Leave and rejoin with Copy link.")).toBeVisible();
  await expectAccessible(play, "play with a host");
  await shot(play, testInfo.outputPath("host-play.png"));

  // Nobody else can read it.
  const outsider = await clientAs(await createUser());
  expect((await outsider.from("event_game_servers").select("host").eq("event_id", event.id)).data).toEqual([]);

  await officerRpc("set_event_team_count", { p_event_id: event.id, p_count: 2 });
  await officerRpc("shuffle_event_teams", { p_event_id: event.id });
  await page.goto(`/officer/events/${event.id}?tab=teams`);
  const panel = page.getByRole("region", { name: "Teams" });
  await panel.getByRole("button", { name: "Open all teams" }).click();
  const mine = panel.getByRole("listitem").filter({ hasText: "Hugo Diaz" }).filter({ has: page.getByRole("button", { name: /^Add link/ }) });
  await mine.getByRole("button", { name: /^Add link/ }).click();
  await panel.getByLabel(/^Private server link for/).fill(LINK);
  await panel.getByLabel(/^Server host/).fill("Arena Server");
  await panel.getByRole("button", { name: "Save link" }).click();
  await expect(panel.getByText("Host: Arena Server")).toBeVisible();
  await expect(play.getByTestId("my-team").getByText(/You should be in Arena Server\. Don't see your group\?/)).toBeVisible();
  await shot(play, testInfo.outputPath("host-team.png"));
  await context.close();
});
