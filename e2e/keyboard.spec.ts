// Keyboard use (WCAG 2.1.1, 2.1.2, 2.4.1, 2.4.3, 2.4.7): what axe can't see.
// Every Tab stop is visible and shows focus, "Skip to content" works, dialogs
// keep focus inside, and closing an inline form gives focus back.
import type { Page } from "@playwright/test";
import { checkInAs, createEvent, createUser, SEEDED, type TestEvent, type TestUser } from "./support/db";
import { answers, expect, isPhone, signIn, test } from "./support/fixtures";

let live: TestEvent;
let member: TestUser;

test.beforeAll(async () => {
  live = await createEvent({ title: "Keyboard Night", open: true });
  member = await createUser({ fullName: "Kay Keyboard" });
  expect(await checkInAs(member, live.code)).toBe("ok");
});

/** Tabs through the page (up to `max` stops): returns the stops that can't be seen or don't show focus. */
async function walk(page: Page, max = 80): Promise<{ stops: number; problems: string[] }> {
  const problems: string[] = [];
  let stops = 0;
  for (; stops < max; stops++) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(30);
    const found = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return { end: true };
      const seen = el.hasAttribute("data-walked");
      el.setAttribute("data-walked", "");
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      const name = `<${el.tagName.toLowerCase()}> ${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}`;
      const bad: string[] = [];
      if (r.width < 2 || r.height < 2) bad.push("no size");
      if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) bad.push("off screen");
      const outline = s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2;
      // The check-in code's real input is see-through; its boxes show the focus.
      if (!outline && s.boxShadow === "none" && el.id !== "code") bad.push("no visible focus");
      return { end: false, seen, problem: bad.length ? `${name}: ${bad.join(", ")}` : null };
    });
    if (found.end || found.seen) break;
    if (found.problem) problems.push(found.problem);
  }
  return { stops, problems };
}

const PAGES: [who: "visitor" | "member" | "officer", path: string][] = [
  ["visitor", "/"], ["visitor", "/join"], ["visitor", "/events"], ["visitor", "/events/EVENT"], ["visitor", "/about"],
  ["visitor", "/links"], ["visitor", "/privacy"], ["visitor", "/terms"], ["visitor", "/install"], ["visitor", "/login"],
  ["member", "/checkin"], ["member", "/play"], ["member", "/profile"], ["officer", "/officer/events/EVENT"],
];

for (const [who, p] of PAGES) {
  test(`${who} ${p}: every Tab stop is on screen and shows focus`, async ({ page }) => {
    const path = p.replace("EVENT", live.id);
    if (who === "visitor") await page.goto(path);
    else await signIn(page, who === "member" ? member : SEEDED.officer, path);
    await page.waitForLoadState("networkidle");
    const { stops, problems } = await walk(page);
    expect(stops, "Tab stops found").toBeGreaterThan(3);
    expect(problems).toEqual([]);
  });
}

test("Skip to content is the first Tab stop and jumps past the nav", async ({ page }) => {
  for (const officer of [false, true]) {
    if (officer) await signIn(page, SEEDED.officer, "/officer/events");
    else await page.goto("/privacy");
    await page.waitForLoadState("networkidle");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await page.keyboard.press("Tab");
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press("Enter");
    await expect(page.locator("main#main")).toBeFocused();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest("main, footer"))).toBe(true);
  }
});

test("the check-in result keeps focus inside; Esc closes the calendar menu, then goes back to the code", async ({ page }) => {
  await signIn(page, member, `/checkin?code=${live.code}`);
  const result = page.getByRole("dialog", { name: "Already checked in" });
  await expect(result).toBeVisible();
  await expect(result.getByRole("heading", { name: "Already checked in" })).toBeFocused();
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    const where = await page.evaluate(() => {
      const el = document.activeElement;
      return !el || el === document.body || !!el.closest("dialog"); // body: the browser's own controls
    });
    expect(where, `Tab ${i + 1} stays in the result`).toBe(true);
  }
  const calendar = result.getByRole("button", { name: /calendar/i });
  await calendar.click();
  await expect(calendar).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(calendar).toHaveAttribute("aria-expanded", "false");
  await expect(calendar).toBeFocused();
  await expect(result).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(result).toBeHidden();
  await expect(page.getByLabel("Enter the 5-letter code")).toBeFocused();
});

test("leaving the check-in result leaves the next page usable", async ({ page }) => {
  await signIn(page, member, `/checkin?code=${live.code}`);
  const result = page.getByRole("dialog", { name: "Already checked in" });
  await expect(result).toBeVisible();
  await result.getByRole("link").last().click();
  await expect(page).not.toHaveURL(/\/checkin/);
  await page.getByRole("contentinfo").getByRole("link", { name: "Terms" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Terms of use" })).toBeVisible();
});

test("officer event page: opening a form moves focus in, cancelling gives it back", async ({ page }) => {
  test.skip(isPhone(page), "same code on phones");
  await signIn(page, SEEDED.officer, `/officer/events/${live.id}`);
  const add = page.getByRole("button", { name: "Add a server" }).or(page.getByRole("button", { name: /Add (another )?server|Post/ })).first();
  await answers(add);
  await add.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Roblox private server link")).toBeFocused();
  await page.getByRole("button", { name: "Cancel" }).first().press("Enter");
  await expect(add).toBeFocused();
});
