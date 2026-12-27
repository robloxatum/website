// The officer event page: one section at a time under a bar that stays on
// screen, with the check-in state, a live count and the Remote.
import { checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname } from "./support/db";
import { expect, isPhone, signIn, test } from "./support/fixtures";
import type { Page } from "@playwright/test";

const bar = (page: Page) => page.getByRole("navigation", { name: "Event sections" });
const tab = (page: Page, name: RegExp) => bar(page).getByRole("link", { name });

test("tabs: one section at a time, kept in the URL, with typed text and the way back from the projector", async ({ page }) => {
  const event = await createEvent({ open: true, title: "Tabs Night" });
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  expect((await officer.rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Plushie" })).error).toBeNull();

  // On now: Check-in first.
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}`);
  await expect(page.getByRole("heading", { name: "Check-in", exact: true })).toBeVisible();
  await expect(tab(page, /^Check-in/)).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("region", { name: "Raffle" })).toHaveCount(0);

  await tab(page, /^Raffle/).click();
  const raffle = page.getByRole("region", { name: "Raffle" });
  await expect(raffle).toBeVisible();
  await expect(page.getByRole("heading", { name: "Check-in", exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/\?tab=raffle$/);

  // The explanation is one tap away.
  const more = raffle.getByText("anyone marked", { exact: false });
  await expect(more).toBeHidden();
  await raffle.getByText("How it works").click();
  await expect(more).toBeVisible();

  // Half-typed text survives a visit to another tab.
  await raffle.getByLabel("Wheel name").fill("Half typed");
  await tab(page, /^Polls/).click();
  await expect(page.getByRole("region", { name: "Live polls" })).toBeVisible();
  await tab(page, /^Raffle/).click();
  await expect(raffle.getByLabel("Wheel name")).toHaveValue("Half typed");

  // Refreshing, and coming back from the projector, keep the tab.
  await page.reload();
  await expect(raffle).toBeVisible();
  await raffle.getByRole("link", { name: "Open on this device Plushie" }).click();
  await page.getByRole("link", { name: "Exit" }).click();
  await expect(page).toHaveURL(new RegExp(`/officer/events/${event.id}\\?tab=raffle$`));
  await expect(raffle).toBeVisible();
});

test("Show on projector comes first on a wheel; Delete is smaller and well away from it", async ({ page }) => {
  const event = await createEvent({ open: true });
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  expect((await officer.rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Plushie" })).error).toBeNull();
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=raffle`);
  const wheel = page.getByRole("article", { name: "Plushie" });
  const [open, rename, del] = await Promise.all(
    [wheel.getByRole("button", { name: /^Show on projector/ }), wheel.getByRole("button", { name: /^Rename/ }), wheel.getByRole("button", { name: /^Delete/ })].map(async (l) => (await l.boundingBox())!),
  );
  expect(open.y + open.height).toBeLessThan(rename.y);
  expect(del.y - (open.y + open.height)).toBeGreaterThan(40);
  expect(del.width * del.height).toBeLessThan((open.width * open.height) / 1.5);
  expect(del.height).toBeGreaterThanOrEqual(44); // still easy to tap on purpose
});

test("the bar stays under the header with nothing showing through, and its count is live", async ({ page }) => {
  const event = await createEvent({ open: true });
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  for (const u of [await createUser(), await createUser()]) expect(await checkInAs(u, event.code)).toBe("ok");
  expect((await officer.rpc("set_event_team_count", { p_event_id: event.id, p_count: 4 })).error).toBeNull();
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=teams`);
  await expect(page.getByTestId("live-count")).toBeVisible();
  await expect(page.getByTestId("live-count")).toHaveText("2 checked in");
  await page.evaluate(() => window.scrollTo(0, 700));
  const { gap, solid, onTop } = await page.evaluate(() => {
    const header = document.querySelector("header")!;
    const sticky = document.querySelector('nav[aria-label="Event sections"]')!.parentElement!;
    const h = header.getBoundingClientRect();
    const b = sticky.getBoundingClientRect();
    const opaque = (el: Element) => !/rgba|\/ 0?\.\d/.test(getComputedStyle(el).backgroundColor);
    const at = document.elementFromPoint(b.left + 5, h.bottom + 2);
    return { gap: b.top - h.bottom, solid: opaque(header) && opaque(sticky), onTop: !!at && sticky.contains(at) };
  });
  expect(gap).toBeLessThanOrEqual(0);
  expect(solid).toBe(true);
  expect(onTop).toBe(true);

  // Someone checks in: the bar follows.
  expect(await checkInAs(await createUser(), event.code)).toBe("ok");
  await expect(page.getByTestId("live-count")).toHaveText("3 checked in");

  // Another tab starts at its top, not halfway down.
  await tab(page, /^Raffle/).click();
  await expect(page.getByRole("heading", { name: "Raffle", exact: true })).toBeInViewport();
});

test("closing check-in updates the bar; a new check-in shows up in the attendance list", async ({ page }) => {
  const event = await createEvent({ open: true });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=attendance`);
  await expect(page.getByText("Nobody has checked in yet")).toBeVisible();
  const zoe = await createUser({ fullName: "Zoe Newcomer" });
  expect(await checkInAs(zoe, event.code)).toBe("ok");
  await expect(page.getByRole("button", { name: /^Left: Zoe Newcomer/ })).toBeVisible();
  await tab(page, /^Check-in/).click();
  await expect(page.getByText("Check-in open", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close check-in" }).click();
  await expect(page.getByText("Check-in closed", { exact: true })).toBeVisible();
});

test("phones: Attendance and Details are under Manage; before an event, Details opens first", async ({ page }) => {
  const live = await createEvent({ open: true });
  const later = await createEvent({ startMin: 60 * 24, endMin: 60 * 26 });
  await signIn(page, SEEDED.officer, `/officer/events/${live.id}`);
  if (isPhone(page)) {
    await expect(tab(page, /attendance|details/i).filter({ visible: true })).toHaveCount(1); // Manage, by its full name
    await tab(page, /^Manage/).click();
    await expect(page.getByRole("heading", { name: /^Attendance/ })).toBeVisible();
    await page.getByRole("navigation", { name: "Manage the event" }).getByRole("link", { name: "Details" }).click();
  } else {
    await expect(tab(page, /^Manage/)).toHaveCount(0);
    await tab(page, /^Details/).click();
  }
  await expect(page.getByRole("heading", { name: "Edit details" })).toBeVisible();
  await expect(page).toHaveURL(/\?tab=details$/);

  await page.goto(`/officer/events/${later.id}`);
  await expect(page.getByRole("heading", { name: "Edit details" })).toBeVisible();
});
