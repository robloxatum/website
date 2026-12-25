// 34. Things that go wrong during an event: the connection drops in the middle
//     of a check-in, a vote or an officer's tap (the page stays, says so, and
//     works on the next try); the end time is wrong; the event is cancelled;
//     check-in is reopened and forgotten; an announcement can't be saved.
import type { Page } from "@playwright/test";
import { admin, attendanceCount, checkInAs, createEvent, createUser, rsvpAs, SEEDED, updateEvent } from "./support/db";
import { expect, expectAccessible, signIn, test } from "./support/fixtures";

const NO_CONNECTION = "No connection. Try again.";
const codeBox = (page: Page) => page.getByLabel("Enter the 5-letter code");
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

/** A screenshot once the animations are over. */
async function shot(page: Page, path: string) {
  await page.waitForTimeout(900);
  await page.screenshot({ path });
}

/** Every POST (server actions) fails, like a phone that lost its signal. Returns "back online". */
async function dropPosts(page: Page) {
  await page.route("**/*", (r) => (r.request().method() === "POST" ? r.abort("internetdisconnected") : r.fallback()));
  return () => page.unrouteAll({ behavior: "wait" });
}

/** The browser logs each failed request; anything else is still a failure. */
function forgiveOffline(errors: string[]) {
  const rest = errors.filter((e) => !/ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_RESET|ERR_FAILED/.test(e));
  errors.splice(0, errors.length, ...rest);
}

test("check-in offline: the page and code stay, and Try again checks in", async ({ page, pageErrors }, testInfo) => {
  const event = await createEvent({ open: true });
  await signIn(page, await createUser(), "/checkin");
  const online = await dropPosts(page);
  await codeBox(page).fill(event.code);
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(NO_CONNECTION);
  await expect(codeBox(page)).toHaveValue(event.code);
  await expectAccessible(page, "check-in, no connection");
  await shot(page, testInfo.outputPath("checkin-offline.png"));
  await online();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "You're checked in!" })).toBeVisible();
  expect(await attendanceCount(event.id)).toBe(1);

  // Checked in: Play is the main way on.
  await shot(page, testInfo.outputPath("checked-in.png"));
  await page.getByRole("link", { name: "Go to Play" }).click();
  await expect(page).toHaveURL(/\/play$/);
  forgiveOffline(pageErrors);
});

test("the check-in went through but the reply was lost: Try again says already checked in", async ({ page, pageErrors }) => {
  const event = await createEvent({ open: true });
  await signIn(page, await createUser(), "/checkin");
  await page.route("**/checkin**", async (r) => {
    if (r.request().method() !== "POST") return r.fallback();
    await r.fetch();
    await r.abort("connectionreset");
  });
  await codeBox(page).fill(event.code);
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(NO_CONNECTION);
  await page.unrouteAll({ behavior: "wait" });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Already checked in" })).toBeVisible();
  expect(await attendanceCount(event.id)).toBe(1);
  forgiveOffline(pageErrors);
});

test("closed check-in: Try again sends the same code once an officer opens it", async ({ page }, testInfo) => {
  const event = await createEvent({ open: false });
  await signIn(page, await createUser(), "/checkin");
  await codeBox(page).fill(event.code);
  await expect(page.getByRole("heading", { name: "Check-in is closed" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Try another code" })).toBeVisible();
  await shot(page, testInfo.outputPath("checkin-closed.png"));
  await updateEvent(event.id, { checkin_open: true });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "You're checked in!" })).toBeVisible();
});

test("voting and officer buttons offline: everything stays, and works on the next try", async ({ page, browser, pageErrors }, testInfo) => {
  const event = await createEvent({ open: true, title: "Bad Wi-Fi Night" });
  const member = await createUser();
  expect(await checkInAs(member, event.code)).toBe("ok");

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=polls`);
  const form = page.getByRole("form", { name: "Create poll" });
  await form.getByLabel("Poll question").fill("Offline?");
  await form.getByLabel("Option 1", { exact: true }).fill("Yes");
  await form.getByLabel("Option 2", { exact: true }).fill("No");
  let online = await dropPosts(page);
  await form.getByRole("button", { name: "Create poll" }).click();
  await expect(form.getByRole("alert")).toHaveText("Connection lost. Check whether it went through before trying again.");
  await expect(form.getByLabel("Poll question")).toHaveValue("Offline?");
  await expect(form.getByLabel("Option 2", { exact: true })).toHaveValue("No");
  await online();
  await form.getByRole("button", { name: "Create poll" }).click();
  const poll = page.getByRole("article", { name: "Offline?" });
  await poll.getByRole("button", { name: "Open", exact: true }).click();
  const ask = poll.getByRole("dialog", { name: "Show results live?" });
  await expect(ask).toContainText("Only 1 person is checked in. Results stay hidden until 5 people vote");
  await expectAccessible(page, "open poll dialog");
  await shot(page, testInfo.outputPath("open-poll.png"));
  online = await dropPosts(page);
  await ask.getByRole("button", { name: "After voting" }).click();
  await expect(ask.getByRole("alert")).toHaveText(NO_CONNECTION);
  await online();
  await ask.getByRole("button", { name: "After voting" }).click();
  await expect(poll.getByText("Open", { exact: true })).toBeVisible();

  const phone = await browser.newPage({ viewport: page.viewportSize()! });
  await signIn(phone, member, "/play");
  const popup = phone.getByRole("dialog", { name: "Offline?" });
  await popup.getByRole("radio", { name: "Yes" }).check();
  const phoneOnline = await dropPosts(phone);
  await popup.getByRole("button", { name: "Vote" }).click();
  await expect(popup.getByText(NO_CONNECTION)).toBeVisible();
  await expect(popup.getByRole("radio", { name: "Yes" })).toBeChecked();
  await shot(phone, testInfo.outputPath("vote-offline.png"));
  await phoneOnline();
  await popup.getByRole("button", { name: "Vote" }).click();
  await expect(popup.getByText("Vote received")).toBeVisible();
  await phone.close();

  // Closing a poll with votes asks first; keeping it open changes nothing.
  await expect(poll.getByTestId("voter-count")).toHaveText("1 voter");
  await poll.getByRole("button", { name: "Close", exact: true }).click();
  const close = poll.getByRole("dialog", { name: "Close this poll with 1 vote?" });
  await expect(close).toContainText("that takes 5 voters");
  await shot(page, testInfo.outputPath("close-poll.png"));
  await close.getByRole("button", { name: "Keep it open" }).click();
  await expect(poll.getByText("Open", { exact: true })).toBeVisible();

  // The check-in toggle.
  await page.goto(`/officer/events/${event.id}?tab=checkin`);
  online = await dropPosts(page);
  await page.getByRole("button", { name: "Close check-in" }).click();
  await expect(page.getByText(NO_CONNECTION)).toBeVisible();
  await online();
  await page.getByRole("button", { name: "Close check-in" }).click();
  await expect(page.getByRole("button", { name: "Open check-in" })).toBeVisible();
  forgiveOffline(pageErrors);
});

test("a wrong end time: a warning before saving, and Extend 30 min puts it right", async ({ page }, testInfo) => {
  const event = await createEvent({ open: true, title: "Short Night", startMin: -60, endMin: 60 });
  const row = async () => (await admin.from("events").select("ends_at, checkin_open, checkin_reopened").eq("id", event.id).single()).data!;
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=details`);
  const ends = page.getByLabel("Ends", { exact: true });
  const starts = await page.getByLabel("Starts", { exact: true }).inputValue();
  const plus = (local: string, min: number) => new Date(Date.parse(`${local}:00Z`) + min * 60_000).toISOString().slice(0, 16);
  // Typed before the page is interactive, nothing hears it: try again.
  await expect(async () => {
    await ends.fill(plus(starts, 120));
    await ends.fill(plus(starts, 10));
    await expect(page.getByText(/^This end time has already passed/)).toBeVisible({ timeout: 1000 });
  }).toPass();
  await shot(page, testInfo.outputPath("end-time-warning.png"));
  let asked = "";
  page.once("dialog", (d) => {
    asked = d.message();
    void d.dismiss();
  });
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => asked).toContain("Save these times anyway?");
  expect(new Date((await row()).ends_at).toISOString()).toBe(event.ends_at);
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(async () => new Date((await row()).ends_at).getTime()).toBeLessThan(Date.now());

  // Ended by mistake: extend it. Check-in is open again, until the new end.
  await page.goto(`/officer/events/${event.id}?tab=checkin`);
  await expect(page.getByText("Closed (event ended)")).toBeVisible();
  await page.getByRole("button", { name: "Extend 30 min" }).evaluate((b) => b.scrollIntoView({ block: "center" }));
  await shot(page, testInfo.outputPath("extend.png"));
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Extend 30 min" }).click();
  await expect(page.getByText(/^Open · closes/)).toBeVisible();
  const first = new Date((await row()).ends_at).getTime();
  expect(Math.abs(first - Date.now() - 30 * 60_000)).toBeLessThan(60_000);
  // Still running: 30 more, without asking.
  await page.getByRole("button", { name: "Extend 30 min" }).click();
  await expect.poll(async () => new Date((await row()).ends_at).getTime()).toBe(first + 30 * 60_000);
  expect(await checkInAs(await createUser(), event.code)).toBe("ok");
});

test("check-in reopened after an event shows when it closes, and closes itself after an hour", async ({ page }) => {
  const event = await createEvent({ open: true, startMin: -300, endMin: -200 });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=checkin`);
  await expect(page.getByRole("button", { name: "Extend 30 min" })).toHaveCount(0); // long over
  await page.getByRole("button", { name: "Reopen check-in" }).click();
  await expect(page.getByText(/^Open · closes \d/)).toBeVisible();
  const { data } = await admin.from("events").select("checkin_reopened_until").eq("id", event.id).single();
  expect(Math.abs(new Date(data!.checkin_reopened_until).getTime() - Date.now() - 60 * 60_000)).toBeLessThan(60_000);
  expect(await checkInAs(await createUser(), event.code)).toBe("ok");
  await updateEvent(event.id, { checkin_reopened_until: ago(1) });
  expect(await checkInAs(await createUser(), event.code)).toBe("closed");
  await page.reload();
  await expect(page.getByRole("button", { name: "Reopen check-in" })).toBeVisible();
});

test("Play after the event says it ended; a cancelled event says so and shows no link", async ({ page }, testInfo) => {
  const event = await createEvent({ open: true, title: "Over Soon Night" });
  const member = await createUser();
  expect(await checkInAs(member, event.code)).toBe("ok");
  const url = "https://www.roblox.com/share?code=cancelled1&type=Server";
  expect((await admin.from("event_game_servers").insert({ event_id: event.id, url, label: "Server 1", position: 0, is_full: false })).error).toBeNull();
  await signIn(page, member, "/play");
  await expect(page.locator('a[href*="cancelled1"]')).toBeVisible();

  await updateEvent(event.id, { state: "cancelled" });
  await page.reload();
  await expect(page.getByRole("heading", { name: "This event was cancelled" })).toBeVisible();
  expect(await page.content()).not.toContain("cancelled1");
  await shot(page, testInfo.outputPath("play-cancelled.png"));

  await updateEvent(event.id, { state: "active", starts_at: ago(120), ends_at: ago(1) });
  await page.reload();
  await expect(page.getByRole("heading", { name: "This event has ended" })).toBeVisible();
  await expect(page.getByText("Thanks for coming to Over Soon Night!")).toBeVisible();
  await expect(page.getByText(/You need to check in/)).toHaveCount(0);
  await expectAccessible(page, "play, event ended");
  await shot(page, testInfo.outputPath("play-ended.png"));
});

test("RSVP: a failed read offers Try again (never a wrong I'm going), and a failed save says so", async ({ page, pageErrors }, testInfo) => {
  const event = await createEvent({ startMin: 60 * 24 * 3, endMin: 60 * 24 * 3 + 120 });
  const member = await createUser();
  await rsvpAs(member, event.id);
  const rsvps = "**/rest/v1/event_rsvps**";
  await page.route(rsvps, (r) => r.abort("internetdisconnected"));
  await signIn(page, member, `/events/${event.id}`);
  await expect(page.getByText("Couldn't load your RSVP. Check your connection.")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: /I.m going/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Try again" }).evaluate((b) => b.scrollIntoView({ block: "center" }));
  await shot(page, testInfo.outputPath("rsvp-failed.png"));
  await page.unroute(rsvps);
  await page.getByRole("button", { name: "Try again" }).click();
  const going = page.getByRole("button", { name: /You.re going/ });
  await expect(going).toHaveAttribute("aria-pressed", "true");

  await page.route(rsvps, (r) => r.abort("internetdisconnected"));
  await going.click();
  await expect(page.getByText(NO_CONNECTION)).toBeVisible({ timeout: 20_000 });
  await expect(going).toBeEnabled();
  await page.unroute(rsvps);
  forgiveOffline(pageErrors);
});

test("a new announcement replaces the old one in one step, with a new id", async ({ page }) => {
  const current = async () => (await admin.from("announcements").select("id, message")).data!;
  await admin.from("announcements").delete().not("id", "is", null);
  await signIn(page, SEEDED.officer, "/officer/announcement");
  const publish = async (text: string) => {
    await page.getByRole("textbox", { name: /^Message/ }).fill(text);
    await page.getByRole("button", { name: "Publish" }).click();
  };
  await publish("First one");
  await expect.poll(async () => (await current()).map((a) => a.message)).toEqual(["First one"]);
  const [first] = await current();
  await publish("Second one");
  await expect.poll(async () => (await current()).map((a) => a.message)).toEqual(["Second one"]);
  expect((await current())[0].id).not.toBe(first.id); // people who dismissed the first see it
  await admin.from("announcements").delete().not("id", "is", null);
});
