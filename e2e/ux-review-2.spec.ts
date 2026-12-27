// 41. Second UX review: opening check-in early asks first, "Not now" leaves a way
//     to answer on Play, signing in to RSVP says what for, and smaller fixes.
import { checkInAs, clientAs, createEvent, createUser, SEEDED, updateEvent, userByUniqname } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, isPhone, signIn, test } from "./support/fixtures";

const rpc = async (fn: string, args: Record<string, unknown>) => {
  const { data, error } = await (await clientAs(await userByUniqname(SEEDED.officer))).rpc(fn, args);
  expect(error, fn).toBeNull();
  return data;
};

test("opening check-in days early asks first", async ({ page }) => {
  const event = await createEvent({ title: "Far Off Night", startMin: 5 * 24 * 60 + 30, endMin: 5 * 24 * 60 + 150 });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=checkin`);
  const open = page.getByRole("button", { name: "Open check-in", exact: true }).first();
  let asked = "";
  page.once("dialog", (d) => {
    asked = d.message();
    void d.dismiss();
  });
  await open.click();
  await expect.poll(() => asked).toMatch(/^This event starts in 5 days \(.+\)\. Open check-in now\?/);
  await expect(open).toBeEnabled();
  page.once("dialog", (d) => void d.accept());
  await open.click();
  await expect(page.getByRole("button", { name: "Close check-in", exact: true }).first()).toBeVisible();
});

test("Not now on a poll and a question: Play lists them, and brings them back", async ({ page }, testInfo) => {
  const event = await createEvent({ open: true, title: "Still Open Night" });
  const member = await createUser({ fullName: "Nora Notnow" });
  expect(await checkInAs(member, event.code)).toBe("ok");
  await rpc("ask_event_question", { p_event_id: event.id, p_text: "Best snack?" });
  const poll = await rpc("create_event_poll", { p_event_id: event.id, p_question: "Next game?", p_kind: "single", p_options: ["Doors", "Bedwars"], p_max_picks: null, p_correct: null });
  await rpc("open_event_poll", { p_poll_id: poll });

  await signIn(page, member, "/play");
  await expect(page.getByRole("heading", { level: 1, name: "Play" })).toBeVisible();
  for (let i = 0; i < 2; i++) await page.getByRole("dialog").getByRole("button", { name: "Not now" }).first().click();
  const still = page.getByRole("region", { name: "Still open" });
  await expect(still.getByRole("listitem")).toHaveCount(2);
  await page.screenshot({ path: testInfo.outputPath("still-open.png") });
  await expectLayoutOk(page, "play, still open");
  await expectAccessible(page, "play, still open");

  await still.getByRole("button", { name: "Vote: Next game?" }).click();
  const popup = page.getByRole("dialog");
  await expect(popup.getByRole("heading", { name: "Next game?" })).toBeVisible();
  await popup.getByText("Doors").click();
  await popup.getByRole("button", { name: /^(Vote|Submit)/ }).click();
  await popup.getByRole("button", { name: "Done" }).click();
  await expect(still.getByRole("listitem")).toHaveCount(1);
  await still.getByRole("button", { name: "Answer: Best snack?" }).click();
  await expect(popup.getByText("Best snack?")).toBeVisible();
});

test("signing in to RSVP says which event", async ({ page }) => {
  const event = await createEvent({ title: "Named Night", startMin: 600, endMin: 700 });
  await page.goto(`/login?next=${encodeURIComponent(`/events/${event.id}?rsvp=1`)}`);
  await expect(page.getByText("Sign in to RSVP to Named Night. We'll bring you right back.")).toBeVisible();
  // Not a public event: says nothing about it.
  await updateEvent(event.id, { state: "archived" });
  const other = await createEvent({ title: "Secret Night", startMin: 600, endMin: 700 });
  await updateEvent(other.id, { state: "archived" });
  await page.goto(`/login?next=${encodeURIComponent(`/events/${other.id}?rsvp=1`)}`);
  await expect(page.getByText("Use your umich.edu Google account.")).toBeVisible();
  await expect(page.getByText("Secret Night")).toHaveCount(0);
});

test("members: an empty search says what didn't match, and clears", async ({ page }) => {
  await signIn(page, SEEDED.officer, "/officer/members");
  const search = page.locator("#member-search");
  await search.fill("zzqqxx");
  await expect(page.getByText("No members match “zzqqxx”.").filter({ visible: true })).toHaveCount(1);
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
});

test("teams: what an officer needs mid-event comes first, and the toast is in view", async ({ page }, testInfo) => {
  const event = await createEvent({ open: true, title: "Phone Teams Night" });
  for (const fullName of ["Ada Lovelace", "Ben Okafor", "Cleo Park", "Dev Shah"]) expect(await checkInAs(await createUser({ fullName }), event.code)).toBe("ok");
  await rpc("set_event_team_count", { p_event_id: event.id, p_count: 2 });
  await rpc("shuffle_event_teams", { p_event_id: event.id });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=teams`);
  const panel = page.getByRole("region", { name: "Teams" });
  const teams = panel.getByRole("list", { name: "Teams" });
  const fold = panel.getByRole("button", { name: /^Team options/ });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  expect((await teams.boundingBox())!.y).toBeLessThan((await fold.boundingBox())!.y);
  if (isPhone(page)) {
    const top = (await panel.boundingBox())!.y;
    expect((await teams.boundingBox())!.y - top, "the teams start within a screen").toBeLessThan(page.viewportSize()!.height);
  }
  await panel.getByRole("button", { name: "Open all teams" }).click();
  const red = teams.getByRole("listitem", { name: "Team Red", exact: true });
  await red.getByRole("button", { name: /^(Ada|Ben|Cleo|Dev) / }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: /^Team Blue/ }).click();
  await expect(panel.getByRole("status")).toBeInViewport({ ratio: 1 });
  await expect(panel.getByRole("status")).toHaveText(/ moved to Team Blue\.$/);
  await expectAccessible(page, "teams, someone moved");
  await page.screenshot({ path: testInfo.outputPath("moved.png") });
  await panel.getByRole("button", { name: "Undo" }).click();
  await expect(red.getByLabel("2 members")).toBeVisible();
});
