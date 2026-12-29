// 49. The projector timer: run from the remote, the same on every screen, in
//     the corner while something else shows, and a bell at zero unless muted.
import type { Page } from "@playwright/test";
import { admin, checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, isPhone, signIn, test } from "./support/fixtures";

const SIZE = { width: 1280, height: 720 };
const view = (p: Page) => p.getByTestId("projector-view");
const big = (p: Page) => p.getByTestId("timer-big");
const corner = (p: Page) => p.getByTestId("timer-corner");
const oneScreen = (p: Page) =>
  expect.poll(() => p.evaluate(() => [document.documentElement.scrollHeight - innerHeight, document.documentElement.scrollWidth - innerWidth])).toEqual([0, 0]);
const shot = async (p: Page, name: string) => {
  if (process.env.SHOTS) await p.screenshot({ path: `design/exports/projector-timer/${name}.png` });
};
/** Counts the notes a page plays. */
const listen = (p: Page) =>
  p.addInitScript(() => {
    const w = window as unknown as { notes: number };
    w.notes = 0;
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...args) {
      w.notes++;
      return start.apply(this, args);
    };
  });
const notes = (p: Page) => p.evaluate(() => (window as unknown as { notes: number }).notes);
const endsIn = async (eventId: string, seconds: number) =>
  expect((await admin.from("event_projector").update({ timer_ends_at: new Date(Date.now() + seconds * 1000).toISOString() }).eq("event_id", eventId)).error).toBeNull();

test("the timer runs from the remote: full screen, paused, longer, in the corner, and it rings", async ({ page, browser }, testInfo) => {
  const device = testInfo.project.name;
  const event = await createEvent({ open: true, title: "Build Challenge Night" });
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  await officer.rpc("ask_event_question", { p_event_id: event.id, p_text: "What should we play?" });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=remote`);
  const projector = await page.context().newPage();
  await listen(projector);
  await projector.setViewportSize(SIZE);
  await projector.goto(`/officer/events/${event.id}/projector`);
  await projector.getByRole("heading", { name: "Build Challenge Night" }).click(); // lets it play sound

  // A second screen, paired, with nobody signed in.
  const paired = await (await browser.newContext({ viewport: SIZE })).newPage();
  const reply = paired.waitForResponse((r) => r.url().endsWith("/projector/screen") && r.ok());
  await paired.goto("/projector");
  const { code } = (await (await reply).json()) as { code: string };
  expect((await officer.rpc("pair_projector_screen", { p_event_id: event.id, p_code: code })).error).toBeNull();
  await expect(view(paired)).toBeVisible();

  const remote = page.getByTestId("remote-timer");
  await expectAccessible(page, "remote: timer not started");
  await expectLayoutOk(page, "remote: timer not started");
  await remote.getByRole("button", { name: "5 min", exact: true }).click();
  for (const p of [projector, paired]) {
    await expect(big(p).getByRole("timer")).toHaveText(/^(5:00|4:5\d)$/);
    await oneScreen(p);
  }
  await expectAccessible(projector, "projector: timer");
  await expect(remote.getByRole("timer")).toHaveText(/^4:5\d$/);
  await shot(projector, `projector-full-${device}`);
  await remote.scrollIntoViewIfNeeded();
  await expect(page.getByTestId("remote-now").locator("..")).toContainText("Behind the timer");
  await shot(page, `remote-running-${device}`);
  await expectAccessible(page, "remote: timer running");
  await expectLayoutOk(page, "remote: timer running");

  await remote.getByRole("button", { name: "Pause" }).click();
  await expect(big(projector)).toContainText("Paused");
  const held = await big(projector).getByRole("timer").innerText();
  await projector.waitForTimeout(1500);
  await expect(big(projector).getByRole("timer")).toHaveText(held);
  await expect(remote.getByRole("timer")).toHaveText(held);
  await remote.getByRole("button", { name: "1 min" }).click();
  await expect(big(projector).getByRole("timer")).toHaveText(/^5:\d\d$/);
  await remote.getByRole("button", { name: "Resume" }).click();
  await expect(big(projector)).not.toContainText("Paused");

  // Something else on screen: the timer makes room, and covers nothing.
  await page.getByRole("button", { name: /What should we play\?/ }).click();
  for (const p of [projector, paired]) {
    await expect(p.getByRole("heading", { name: "What should we play?" })).toBeVisible();
    await expect(corner(p).getByRole("timer")).toHaveText(/^5:\d\d$/);
    await expect(big(p)).toHaveCount(0);
    await expect(page.getByText("Behind the timer")).toHaveCount(0);
    await oneScreen(p);
    const box = (await corner(p).boundingBox())!;
    const below = (await view(p).boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(below.y + 1);
    expect(box.x + box.width).toBeLessThanOrEqual(SIZE.width);
  }
  await expectAccessible(projector, "projector: timer in the corner");
  await shot(projector, `projector-corner-${device}`);
  await remote.getByRole("button", { name: "Fill the screen" }).click();
  await expect(big(projector)).toBeVisible();
  await remote.getByRole("button", { name: "Move to the corner" }).click();
  await expect(corner(projector)).toBeVisible();

  // Zero: every screen says so, the one that was clicked rings once, the other can't.
  expect(await notes(projector)).toBe(0);
  await endsIn(event.id, 3);
  for (const p of [projector, paired]) await expect(corner(p)).toContainText("Time's up!", { timeout: 10_000 });
  await expect(remote).toContainText("Time's up!");
  await expect.poll(() => notes(projector)).toBe(8);
  await shot(projector, `projector-corner-over-${device}`);
  await projector.waitForTimeout(3500); // another reply or two
  expect(await notes(projector)).toBe(8);

  // More time from zero, then muted: silent.
  await remote.getByRole("button", { name: "1 min" }).click();
  await expect(corner(projector).getByRole("timer")).toHaveText(/^(1:00|0:5\d)$/);
  await remote.getByRole("button", { name: "Mute", exact: true }).click();
  await expect(remote).toContainText("Muted: no sound at zero.");
  await remote.getByRole("button", { name: "Fill the screen" }).click();
  await expect(big(projector)).toBeVisible();
  await endsIn(event.id, 2);
  await expect(big(projector)).toContainText("Time's up!", { timeout: 10_000 });
  await shot(projector, `projector-over-${device}`);
  await projector.waitForTimeout(1000);
  expect(await notes(projector)).toBe(8);

  await remote.getByRole("button", { name: "Stop" }).click();
  await expect(big(projector)).toHaveCount(0);
  await expect(projector.getByRole("heading", { name: "What should we play?" })).toBeVisible();

  // Your own time; one that can't be is refused.
  await remote.getByRole("button", { name: "Other" }).click();
  await remote.getByRole("button", { name: "Start", exact: true }).click();
  await expect(remote.getByRole("alert")).toHaveText("Pick a time from 5 seconds to 3 hours.");
  await expectAccessible(page, "remote: your own time");
  await expectLayoutOk(page, "remote: your own time");
  await remote.getByLabel("Minutes").fill("90");
  await remote.getByLabel("Seconds").fill("30");
  await remote.getByRole("button", { name: "Start", exact: true }).evaluate((el) => el.scrollIntoView({ block: "center" }));
  await shot(page, `remote-own-time-${device}`);
  await remote.getByRole("button", { name: "Start", exact: true }).click();
  await expect(corner(projector).getByRole("timer")).toHaveText(/^1:30:(30|2\d)$/);
  await remote.getByRole("button", { name: "Fill the screen" }).click();
  await expect(big(projector)).toBeVisible();
  await oneScreen(projector);
  const digits = (await big(projector).getByRole("timer").boundingBox())!;
  expect(digits.width).toBeLessThanOrEqual(SIZE.width);

  // Left alone after zero, it goes by itself.
  await endsIn(event.id, -58);
  await expect(big(projector)).toHaveCount(0, { timeout: 10_000 });
  await expect(remote.getByRole("button", { name: "5 min", exact: true })).toBeVisible({ timeout: 15_000 });
  await paired.context().close();
});

test("members can't run the timer, and small screens fit it", async ({ page }) => {
  test.skip(isPhone(page), "sets its own sizes");
  const event = await createEvent({ open: true, title: "Small Screens" });
  const { error } = await (await clientAs(await userByUniqname(SEEDED.member))).rpc("control_projector_timer", { p_event_id: event.id, p_action: "start", p_seconds: 60 });
  expect(error?.code).toBe("42501");
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  await officer.rpc("control_projector_timer", { p_event_id: event.id, p_action: "start", p_seconds: 10_800 });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/projector`);
  for (const action of ["big", "corner"]) {
    await officer.rpc("control_projector_timer", { p_event_id: event.id, p_action: action, p_seconds: null });
    await expect((action === "big" ? big : corner)(page)).toBeVisible();
    for (const [width, height] of [[390, 844], [844, 390], [1024, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await oneScreen(page);
      const box = (await (action === "big" ? big : corner)(page).getByRole("timer").boundingBox())!;
      expect(box.x, `${action} ${width}`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `${action} ${width}`).toBeLessThanOrEqual(width);
      if (action === "corner") {
        const tools = (await page.getByTestId("projector-tools").boundingBox())!;
        expect(tools.x, `tools ${width}`).toBeGreaterThanOrEqual(0);
        expect(tools.x + tools.width).toBeLessThanOrEqual(box.x);
      }
    }
  }
});

test("after a reload the projector asks for a click before it can ring; a laptop that slept past zero stays quiet", async ({ page }) => {
  const event = await createEvent({ open: true, title: "Reloaded Night" });
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  const start = async () => expect((await officer.rpc("control_projector_timer", { p_event_id: event.id, p_action: "start", p_seconds: 120 })).error).toBeNull();
  await listen(page);
  await page.setViewportSize(SIZE);
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/projector`);
  await expect(page.getByRole("heading", { name: "Reloaded Night" })).toBeVisible();
  const hint = page.getByText("Click for sound");
  await expect(hint).toHaveCount(0); // nothing to hear yet
  await start();
  await expect(hint).toBeVisible();
  await expectAccessible(page, "projector: click for sound");
  await oneScreen(page);
  await hint.click();
  await expect(hint).toHaveCount(0);
  await page.reload();
  await expect(hint).toBeVisible();
  await big(page).click();
  await expect(hint).toHaveCount(0);

  await endsIn(event.id, -10); // as if it had slept through zero
  await expect(big(page)).toContainText("Time's up!");
  await page.waitForTimeout(1500);
  expect(await notes(page)).toBe(0);
  await start();
  await expect(big(page)).not.toContainText("Time's up!");
  await endsIn(event.id, 2);
  await expect.poll(() => notes(page), { timeout: 10_000 }).toBe(8);
});

test("a raffle wheel made on another screen can be spun from a remote that was already open", async ({ page }) => {
  const event = await createEvent({ open: true, title: "Late Wheel Night" });
  expect(await checkInAs(await createUser({ fullName: "Ada Late" }), event.code)).toBe("ok");
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=remote`);
  await expect(page.getByTestId("remote")).toBeVisible();
  expect((await officer.rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Robux card" })).error).toBeNull();
  const { data: wheel } = await admin.from("raffle_wheels").select("id").eq("event_id", event.id).single();
  expect((await officer.rpc("set_projector", { p_event_id: event.id, p_view: "raffle", p_item_id: wheel!.id })).error).toBeNull();
  await expect(page.getByTestId("remote").getByRole("button", { name: /^Spin/ })).toBeVisible();
  await expect(page.getByRole("list", { name: "Polls, questions and raffles" })).toContainText("1 in the draw");
});
