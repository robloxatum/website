// Pages don't move under a finger while they load. On the event page the
// buttons under the title may come late (they wait for the member's check-ins),
// but their room is kept, so the facts and their map link below stay put; so is
// the room for "First time?" when signed out. And "Get the app" is there from
// the first moment, or not at all (src/lib/first-paint.ts).
import { spawn } from "node:child_process";
import type { Page } from "@playwright/test";
import { checkInAs, createEvent, createUser } from "./support/db";
import { expect, isPhone, signIn, test } from "./support/fixtures";

/** Makes every read of the check-ins wait, as on a slow day; resolves when they can go on. */
function holdCheckIns(seconds: number): Promise<number | null> {
  const p = spawn("docker", ["exec", "-i", "supabase_db_website", "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-qAt"]);
  p.stdin.end(`begin; lock table public.attendance in access exclusive mode; select pg_sleep(${seconds}); commit;`);
  return new Promise((resolve) => p.on("close", resolve));
}

type Frame = { y: number; buttons: boolean; bar: boolean };

/** From the next page load on, notes at every frame where `what` is, and which late parts are there. */
async function watch(page: Page, what: string) {
  await page.addInitScript((selector) => {
    const seen: Frame[] = [];
    Object.assign(window, { seen });
    const look = () => {
      const el = document.querySelector(selector);
      if (el)
        seen.push({
          y: Math.round(el.getBoundingClientRect().top + scrollY),
          buttons: !!document.querySelector("main [data-testid=primary-actions]"),
          bar: !!document.querySelector<HTMLElement>("[aria-label='Get the app']")?.offsetHeight,
        });
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, what);
}
const frames = (page: Page) => page.evaluate(() => (window as unknown as { seen: Frame[] }).seen);
const FACTS = "main article dl";

for (const [when, times, buttons] of [
  ["on event day", { open: true }, 2],
  ["before event day", { startMin: 5000, endMin: 5120 }, 1],
  ["after the event", { startMin: -500, endMin: -300 }, 0],
] as const) {
  for (const who of buttons === 2 ? ["a member", "a member who's checked in"] : ["a member"]) {
    test(`${who} sees the facts stay put while the buttons load, ${when}`, async ({ page }) => {
      const event = await createEvent({ ...times, location: "BBB 1670" });
      const member = await createUser();
      if (who !== "a member") expect(await checkInAs(member, event.code)).toBe("ok");
      await signIn(page, member, "/");
      await watch(page, FACTS);
      const held = holdCheckIns(1.5);
      await page.waitForTimeout(300);
      await page.goto(`/events/${event.id}`, { waitUntil: "commit" });
      expect(await held).toBe(0);
      await expect(page.locator(FACTS)).toBeVisible();
      await expect(page.locator("main [data-testid=primary-actions]").locator("a, button")).toHaveCount(who === "a member" ? buttons : 1);
      await page.waitForTimeout(500);
      const seen = await frames(page);
      expect(seen.some((s) => !s.buttons), "the facts showed before the buttons").toBe(true);
      expect([...new Set(seen.map((s) => s.y))]).toHaveLength(1);
      // On a phone "Get the app" is above it all that time.
      expect([...new Set(seen.map((s) => s.bar))]).toEqual([isPhone(page)]);
    });
  }

  test(`signed out, the facts stay put when "First time?" appears, ${when}`, async ({ page }) => {
    const event = await createEvent({ ...times, location: "BBB 1670" });
    await watch(page, FACTS);
    await page.goto(`/events/${event.id}`);
    await expect(page.locator(FACTS)).toBeVisible();
    await expect(page.locator("main").getByText("First time?")).toHaveCount(buttons ? 1 : 0);
    await page.waitForTimeout(500);
    const seen = await frames(page);
    expect([...new Set(seen.map((s) => s.y))]).toHaveLength(1);
    expect(seen.some((s) => s.bar)).toBe(false);
  });
}

test("'Get the app' never pushes a page down: there from the start, also when Android offers to install", async ({ page }) => {
  test.skip(!isPhone(page), "phones only");
  await signIn(page, await createUser(), "/");
  await watch(page, "main");
  const bar = page.getByRole("region", { name: "Get the app" });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 740 });
    for (const path of ["/", "/events", "/links"]) {
      await page.goto(path);
      await expect(bar).toBeVisible();
      await page.waitForTimeout(400);
      await page.evaluate(() => window.dispatchEvent(new Event("beforeinstallprompt")));
      await expect(bar.getByRole("button", { name: "Install" })).toBeVisible();
      await page.waitForTimeout(100);
      const seen = await frames(page);
      expect([...new Set(seen.map((s) => `${s.y} ${s.bar}`))], `${path} at ${width}`).toHaveLength(1);
    }
  }
});
