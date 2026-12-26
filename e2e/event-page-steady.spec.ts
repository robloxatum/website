// The event page doesn't move under a finger: the buttons under the title may
// come late (they wait for the member's check-ins), but their room is kept, so
// the facts and their map link below stay where they are.
import { spawn } from "node:child_process";
import { createEvent, SEEDED } from "./support/db";
import { expect, signIn, test } from "./support/fixtures";

/** Makes every read of the check-ins wait, as on a slow day; resolves when they can go on. */
function holdCheckIns(seconds: number): Promise<number | null> {
  const p = spawn("docker", ["exec", "-i", "supabase_db_website", "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-qAt"]);
  p.stdin.end(`begin; lock table public.attendance in access exclusive mode; select pg_sleep(${seconds}); commit;`);
  return new Promise((resolve) => p.on("close", resolve));
}

for (const [when, times, buttons] of [
  ["on event day", { open: true }, 2],
  ["before event day", { startMin: 5000, endMin: 5120 }, 1],
  ["after the event", { startMin: -500, endMin: -300 }, 0],
] as const) {
  test(`the facts stay put while the buttons load, ${when}`, async ({ page }) => {
    const event = await createEvent({ ...times, location: "BBB 1670" });
    await signIn(page, SEEDED.member, "/");
    // Every height the facts are shown at, and whether the buttons were there.
    await page.addInitScript(() => {
      localStorage.setItem("install-bar-dismissed-at", String(Date.now())); // "Get the app" has its own room to take
      const seen: { y: number; buttons: boolean }[] = [];
      Object.assign(window, { seen });
      const look = () => {
        const facts = document.querySelector("main article dl");
        if (facts) seen.push({ y: Math.round(facts.getBoundingClientRect().top + scrollY), buttons: !!document.querySelector("main [data-testid=primary-actions]") });
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    const held = holdCheckIns(1.5);
    await page.waitForTimeout(300);
    await page.goto(`/events/${event.id}`, { waitUntil: "commit" });
    expect(await held).toBe(0);
    await expect(page.locator("main article dl")).toBeVisible();
    await expect(page.locator("main [data-testid=primary-actions]").locator("a, button")).toHaveCount(buttons);
    await page.waitForTimeout(500);
    const seen = await page.evaluate(() => (window as unknown as { seen: { y: number; buttons: boolean }[] }).seen);
    expect(seen.some((s) => !s.buttons), "the facts showed before the buttons").toBe(true);
    expect([...new Set(seen.map((s) => s.y))]).toHaveLength(1);
  });
}
