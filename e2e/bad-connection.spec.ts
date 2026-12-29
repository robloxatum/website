// 51. A bad connection at an event: the page's scripts never arrive, live
//     updates are blocked, or someone types before the page is ready. Checking
//     in, RSVPs and votes still go through, and say so.
import type { Page } from "@playwright/test";
import { admin, attendanceCount, checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, signIn, test } from "./support/fixtures";

/** From now on none of the site's scripts load (nothing is saved from before either: each test has a new browser). */
const blockScripts = (page: Page) => page.route(/\/_next\/static\/.*\.js/, (r) => r.abort());
/** The browser itself logs what it couldn't load; anything else still fails the test. */
const forgive = (errors: string[]) => {
  const real = errors.filter((e) => !/Failed to load resource|ERR_|WebSocket|access control checks/.test(e));
  errors.splice(0, errors.length, ...real);
};
const openPoll = async (eventId: string, question: string) => {
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  const { data, error } = await officer.rpc("create_event_poll", { p_event_id: eventId, p_question: question, p_kind: "single", p_options: ["Doors", "Bedwars"], p_max_picks: null, p_correct: null });
  expect(error).toBeNull();
  expect((await officer.rpc("open_event_poll", { p_poll_id: data })).error).toBeNull();
  return data as string;
};
const voters = async (poll: string) => (await admin.from("poll_voters").select("*", { count: "exact", head: true }).eq("poll_id", poll)).count;

test("no scripts: the QR link and a typed code check in; a wrong code says so and can be tried again", async ({ page, pageErrors }) => {
  const event = await createEvent({ open: true, title: "Blocked Night" });
  await blockScripts(page);
  await signIn(page, await createUser({ fullName: "Ada Blocked" }), `/checkin?code=${event.code}`);
  await page.getByRole("button", { name: "Check In", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You're checked in!" })).toBeVisible();
  await expect(page.getByText("Blocked Night")).toBeVisible();
  await page.reload(); // safe: nothing is sent again
  await expect(page.getByRole("heading", { name: "You're checked in!" })).toBeVisible();
  await expectAccessible(page, "checked in without scripts");
  await expectLayoutOk(page, "checked in without scripts");
  expect(await attendanceCount(event.id)).toBe(1);

  await page.context().clearCookies();
  await signIn(page, await createUser({ fullName: "Ben Blocked" }), "/checkin");
  const box = page.getByLabel("Enter the 5-letter code");
  await box.fill("ZZZZZ");
  await page.getByRole("button", { name: "Check In", exact: true }).click();
  await expect(page.getByText(/That code didn't work/)).toBeVisible();
  await box.fill(event.code);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "You're checked in!" })).toBeVisible();
  expect(await attendanceCount(event.id)).toBe(2);
  forgive(pageErrors);
});

test("no scripts: RSVP and undo it, from the event page", async ({ page, pageErrors }) => {
  const event = await createEvent({ title: "Blocked Build Night", startMin: 60, endMin: 180 });
  const going = async () => (await admin.from("event_rsvps").select("*", { count: "exact", head: true }).eq("event_id", event.id)).count;
  await blockScripts(page);
  await signIn(page, await createUser({ fullName: "Cleo Blocked" }), `/events/${event.id}`);
  await page.getByRole("button", { name: /I.m going/ }).click();
  await expect(page.getByText("You're going. You're on the list.")).toBeVisible();
  await expectAccessible(page, "plain RSVP page");
  await expectLayoutOk(page, "plain RSVP page");
  expect(await going()).toBe(1);
  await page.getByRole("button", { name: "Can't make it" }).click();
  await expect(page.getByText("You're not on the list.")).toBeVisible();
  expect(await going()).toBe(0);
  forgive(pageErrors);
});

test("no scripts: vote from the plain page, once", async ({ page, pageErrors }) => {
  const event = await createEvent({ open: true, title: "Blocked Vote Night" });
  const user = await createUser({ fullName: "Dev Blocked" });
  expect(await checkInAs(user, event.code)).toBe("ok");
  const poll = await openPoll(event.id, "Next game?");
  await blockScripts(page);
  await signIn(page, user, "/play");
  await page.getByRole("link", { name: "Poll not showing up? Vote here" }).click();
  await expect(page.getByRole("heading", { name: "Next game?" })).toBeVisible();
  await expectAccessible(page, "plain voting page");
  await expectLayoutOk(page, "plain voting page");
  await page.getByText("Doors").click();
  await page.getByRole("button", { name: "Vote", exact: true }).click();
  await expect(page.getByText("Vote received")).toBeVisible();
  await expect(page.getByRole("button", { name: "Vote", exact: true })).toHaveCount(0);
  expect(await voters(poll)).toBe(1);
  forgive(pageErrors);
});

test("typed before the page was ready: the code still goes in, and an officer's question can be sent", async ({ page, browser, pageErrors }) => {
  const event = await createEvent({ open: true, title: "Early Typing Night" });
  // The scripts wait until something has been typed.
  const slow = async (p: Page) => {
    let go = () => {};
    const typed = new Promise<void>((r) => (go = r));
    await p.route(/\/_next\/static\/.*\.js/, async (r) => {
      await typed;
      await r.continue().catch(() => {});
    });
    return go;
  };
  const go = await slow(page);
  await signIn(page, await createUser({ fullName: "Eve Early" }), "/checkin", { waitUntil: "commit" });
  await page.getByLabel("Enter the 5-letter code").fill(event.code);
  go();
  await expect(page.getByRole("heading", { name: "You're checked in!" })).toBeVisible();

  const officer = await browser.newPage();
  const goOfficer = await slow(officer);
  await signIn(officer, SEEDED.officer, `/officer/events/${event.id}?tab=questions`, { waitUntil: "commit" });
  const panel = officer.getByRole("region", { name: "Live questions" });
  await panel.getByLabel("Question", { exact: true }).fill("What should we play?");
  goOfficer();
  await panel.getByRole("button", { name: "Ask" }).click();
  await expect(panel.getByText(/^Open · asked/)).toBeVisible();
  await officer.close();
  forgive(pageErrors);
});

test("live updates blocked: checking in works, and a poll still comes up by itself", async ({ page, pageErrors }) => {
  const event = await createEvent({ open: true, title: "No Live Night" });
  await page.routeWebSocket(/realtime/, (ws) => ws.close());
  await signIn(page, await createUser({ fullName: "Fay Nolive" }), `/checkin?code=${event.code}`);
  await expect(page.getByRole("heading", { name: "You're checked in!" })).toBeVisible();
  await page.getByRole("link", { name: "Go to Play" }).click();
  await expect(page.getByRole("button", { name: "I'm leaving" })).toBeVisible();
  const poll = await openPoll(event.id, "Still works?");
  const popup = page.getByRole("dialog", { name: "Still works?" });
  await expect(popup).toBeVisible({ timeout: 14_000 });
  await popup.getByText("Doors").click();
  await popup.getByRole("button", { name: "Vote" }).click();
  await expect(popup.getByText("Vote received")).toBeVisible();
  expect(await voters(poll)).toBe(1);
  forgive(pageErrors);
});

test("a checked-in phone listens on two channels in all, and hears a poll live", async ({ page }) => {
  const event = await createEvent({ open: true, title: "One Channel Night" });
  const joined: string[] = [];
  const heard: string[] = [];
  page.on("websocket", (ws) => {
    ws.on("framesent", ({ payload }) => {
      const [, , topic, name] = JSON.parse(String(payload)) as string[];
      if (name === "phx_join") joined.push(topic.replace("realtime:", ""));
    });
    ws.on("framereceived", ({ payload }) => {
      // Text or binary: the channel's name, then the message's.
      if (String(payload).split(`event:${event.id}`)[1]?.includes("poll")) heard.push("poll");
    });
  });
  const member = await createUser({ fullName: "Uma Onechannel" });
  await signIn(page, member, `/checkin?code=${event.code}`);
  await expect(page.getByRole("heading", { name: "You're checked in!" })).toBeVisible();
  await page.getByRole("link", { name: "Go to Play" }).click();
  await expect(page.getByRole("button", { name: "I'm leaving" })).toBeVisible();
  await expect.poll(() => [...new Set(joined)].sort()).toEqual([`event:${event.id}`, `wins:${member.id}`]);
  await page.waitForTimeout(1500); // joined, not only asked
  await openPoll(event.id, "Heard live?");
  await expect(page.getByRole("dialog", { name: "Heard live?" })).toBeVisible({ timeout: 5_000 });
  await expect.poll(() => heard.length).toBeGreaterThan(0);
});
