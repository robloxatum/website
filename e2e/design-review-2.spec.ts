// 18. Design review 2: the phone Check In button (navy, yellow on event day),
//     event-page facts on phones, card "Details" links on phones, Join page
//     wording and FAQ, and the home page without the Featured panel.
import type { Locator, Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createEvent, SEEDED } from "./support/db";
import { expect, expectLayoutOk, isPhone, signIn, test } from "./support/fixtures";

const DAY = 24 * 3600_000;
const box = async (l: Locator) => (await l.boundingBox())!;

/** "YYYY-MM-DDTHH:mm" in Ann Arbor time, for datetime-local inputs. */
function clubInput(date: Date) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: "America/Detroit", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(date)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** Created in the officer form, so the cached event lists (home, tab bar) pick it up straight away. */
async function officerCreatesEvent(page: Page, start: Date, minutes: number) {
  await signIn(page, SEEDED.officer, "/officer/events/new");
  const title = `E2E Review2 ${randomUUID().slice(0, 6)}`;
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Starts").fill(clubInput(start));
  await page.getByLabel("Ends").fill(clubInput(new Date(start.getTime() + minutes * 60_000)));
  await page.getByLabel("Location").fill("BBB 1670");
  await page.getByRole("button", { name: "Create event" }).click();
  await expect(page).toHaveURL(/\/officer\/events\/[0-9a-f-]{36}\?saved=1$/);
  return title;
}

async function setFeatured(page: Page, on: boolean) {
  await signIn(page, SEEDED.officer, "/officer/content");
  const featured = page.locator("section").filter({ has: page.getByRole("heading", { name: "Featured panel", exact: true }) });
  const toggle = featured.getByRole("switch");
  if ((await toggle.isChecked()) === on) return;
  await toggle.setChecked(on, { force: true }); // the input is visually hidden behind its switch
  await featured.getByRole("button", { name: "Save" }).click();
  await expect(featured.getByText("Saved. It's live on the site now.")).toBeVisible();
}

test("phone Check In: navy with a yellow icon, yellow from 2 hours before an event until it ends; desktop unchanged", async ({ page, browser }) => {
  // Starts in an hour: inside the check-in window.
  await officerCreatesEvent(page, new Date(Date.now() + 60 * 60_000), 120);
  const visitor = await browser.newPage({ viewport: page.viewportSize()! });
  try {
    await visitor.goto("/");
    if (!isPhone(page)) {
      // Desktop: the header button as before (outline for visitors), no tab bar.
      const header = visitor.locator("header").first();
      await expect(header.getByRole("link", { name: "Check In" })).toBeVisible();
      await expect(header.getByRole("link", { name: "Check In" })).not.toHaveClass(/bg-maize/);
      await expect(visitor.getByRole("navigation").getByRole("link", { name: "Check In", exact: true })).toBeHidden();
      return;
    }
    const tab = visitor.getByRole("navigation").getByRole("link", { name: "Check In", exact: true });
    const button = tab.locator("span").first();
    await expect(tab).toHaveAttribute("data-highlight", "true");
    await expect(button).toHaveClass(/bg-maize/);
    await visitor.screenshot({ path: test.info().outputPath("tab-event-day.png") });

    // Long after every test event: no check-in window open, so navy with a yellow icon.
    await visitor.clock.setFixedTime(new Date(Date.now() + 400 * DAY));
    await visitor.reload();
    await expect(tab).toBeVisible();
    await expect(tab).not.toHaveAttribute("data-highlight");
    await expect(button).toHaveClass(/bg-navy/);
    await expect(button).not.toHaveClass(/bg-maize/);
    expect(await tab.locator("svg").evaluate((el) => getComputedStyle(el).color)).toBe("rgb(240, 196, 19)");
    await visitor.screenshot({ path: test.info().outputPath("tab-normal.png") });
  } finally {
    await visitor.close();
  }
});

test("event page on phones: date and time share a row, the location card opens the map", async ({ page }) => {
  const event = await createEvent({ startMin: 60 * 24 * 4, endMin: 60 * 24 * 4 + 120, location: "CCCB 1420" });
  await page.goto(`/events/${event.id}`);
  const fact = (name: string) => page.locator("main article dl > div").filter({ hasText: name });
  await expect(fact("Location")).toContainText("Central Campus Classroom Building"); // streamed in
  for (const name of ["Date", "Time", "Location"]) await expect(fact(name)).toBeVisible();
  await fact("Location").scrollIntoViewIfNeeded(); // under the RSVP button and the flyer's cover
  const [date, time, location] = [await box(fact("Date")), await box(fact("Time")), await box(fact("Location"))];
  expect(Math.abs(date.y - time.y)).toBeLessThan(2); // one row (also on desktop, as before)
  expect(time.x).toBeGreaterThan(date.x);
  if (isPhone(page)) {
    expect(location.y).toBeGreaterThan(date.y + date.height - 1); // its own row, full width
    expect(location.width).toBeGreaterThan(date.width * 1.8);
    // The RSVP button is right above the facts.
    const rsvp = page.getByTestId("primary-actions").getByRole("link", { name: "RSVP with umich" });
    expect((await box(rsvp)).y + (await box(rsvp)).height).toBeLessThan(date.y);
  }
  // Anywhere on the card is the map link (not just the word "Map").
  const hit = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x, y)?.closest("a")?.getAttribute("href") ?? null,
    [location.x + location.width - 8, location.y + location.height / 2],
  );
  expect(hit).toMatch(/^https:\/\/www\.google\.com\/maps\//);
  await page.screenshot({ path: test.info().outputPath("event-facts.png") });
  await expectLayoutOk(page, "event page facts");
});

test("event cards show 'Details →' on phones too (Events page and Home)", async ({ page }) => {
  await officerCreatesEvent(page, new Date(Date.now() + 3 * DAY), 90);
  await page.context().clearCookies();
  for (const path of ["/events", "/"]) {
    await page.goto(path);
    // Home shows the three soonest (often other tests' live events); every one has Details.
    const cards = page.locator("main a[href^='/events/']");
    const card = path === "/" ? cards.first() : cards.filter({ hasText: "E2E Review2" }).first();
    await expect(card.getByText("Details", { exact: true }), path).toBeVisible();
  }
});

test("Join page is short: what we do, the next event, sign up, then GroupMe and Discord; the rest is on Links", async ({ page }) => {
  await createEvent({ startMin: 60 * 24 * 5, endMin: 60 * 24 * 5 + 60 });
  await page.goto("/join");
  const main = page.locator("main"); // not the streamed copy React swaps in
  const join = main.getByRole("button", { name: "Join with umich" });
  await expect(join).toBeVisible();
  const helper = main.getByText("After that, RSVP and check-in take one tap.", { exact: true });
  // Polled: a read can land on an element React is just replacing (empty style).
  await expect.poll(() => helper.evaluate((el) => getComputedStyle(el).fontSize)).toBe("14px");
  await expect.poll(() => helper.evaluate((el) => getComputedStyle(el).color)).toBe("rgb(169, 190, 208)"); // fg-2

  await expect(main.getByText(/no experience needed/i)).toHaveCount(1); // once
  const order = [
    main.getByText(/^No experience needed/),
    main.getByText("Game Nights", { exact: true }),
    main.locator("a[href^='/events/']"),
    join,
    main.getByRole("link", { name: /Join our GroupMe/ }),
    main.getByRole("link", { name: /Join our Discord/ }),
    main.getByRole("link", { name: "More links and questions" }),
  ];
  const tops = [];
  for (const l of order) tops.push((await box(l)).y);
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  // On a small phone the Join button is on the first screen, clear of the bottom bar.
  if (isPhone(page)) {
    await page.setViewportSize({ width: 375, height: 667 });
    const bar = (await box(page.getByRole("navigation").filter({ visible: true }).last())).y;
    const b = await box(join);
    expect(b.y + b.height).toBeLessThanOrEqual(bar);
  }
  await expect(main.getByRole("link", { name: /Instagram|LinkedIn|Maize Pages/ })).toHaveCount(0);
  await expect(main.locator("details")).toHaveCount(0);
  // Two phone screens at most, footer included.
  if (isPhone(page)) expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThan(page.viewportSize()!.height * 2);
  await page.screenshot({ path: test.info().outputPath("join.png"), fullPage: true });
  await expectLayoutOk(page, "join");
  await main.getByRole("link", { name: "More links and questions" }).click();
  await expect(page).toHaveURL(/\/links$/);
});

test("Links page: FAQ minus when open, Events page link, the Roblox question", async ({ page }) => {
  await page.goto("/links");
  const main = page.locator("main");
  const roblox = main.locator("details").filter({ hasText: "Are you part of Roblox?" });
  await expect(roblox).toHaveCount(1);
  // Retried: a click can land on a copy React swaps out, leaving it closed.
  await expect(async () => {
    if (!(await roblox.evaluate((d) => (d as HTMLDetailsElement).open))) await roblox.locator("summary").click();
    await expect(roblox).toHaveAttribute("open", "", { timeout: 1_000 });
  }).toPass();
  await expect(roblox).toContainText(
    "No. We're an independent student org. Roblox has partnered with us on events like our game jams and Player to Pro.",
  );
  await expect(roblox.locator("svg.lucide-minus")).toBeVisible();
  await expect(roblox.locator("svg.lucide-plus")).toBeHidden();
  const closed = main.locator("details:not([open])").first();
  await expect(closed.locator("svg.lucide-plus")).toBeVisible();
  await expect(closed.locator("svg.lucide-minus")).toBeHidden();

  const where = main.locator("details").filter({ hasText: "When and where do you meet?" });
  await where.locator("summary").click();
  await expect(where.getByRole("link", { name: "Events page" })).toHaveAttribute("href", "/events");
  await page.screenshot({ path: test.info().outputPath("links.png"), fullPage: true });
});

test("home without the Featured panel: Upcoming Events takes the full width", async ({ page, browser }) => {
  await setFeatured(page, false);
  const visitor = await browser.newPage({ viewport: page.viewportSize()! });
  try {
    await visitor.goto("/");
    await expect(visitor.getByText("Featured", { exact: true })).toHaveCount(0);
    const panel = visitor.locator("section").filter({ has: visitor.getByRole("heading", { name: "Upcoming Events" }) });
    const banner = visitor.locator("main section").filter({ hasText: "Build · Create · Connect" });
    const [p, b] = [await box(panel), await box(banner)];
    expect(Math.abs(p.width - b.width)).toBeLessThan(2);
    expect(Math.abs(p.x - b.x)).toBeLessThan(2);
    // Three or more upcoming: three across on desktop.
    const items = panel.locator("ul > li");
    if (!isPhone(page) && (await items.count()) === 3) {
      const tops = await Promise.all((await items.all()).map(async (l) => (await box(l)).y));
      expect(new Set(tops.map(Math.round)).size).toBe(1);
    }
    await visitor.screenshot({ path: test.info().outputPath("home-no-featured.png"), fullPage: true });
    await expectLayoutOk(visitor, "home without featured");
  } finally {
    await visitor.close();
    await setFeatured(page, true);
  }
});
