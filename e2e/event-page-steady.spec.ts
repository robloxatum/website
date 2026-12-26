// Pages don't move under a finger while they load. On the event page the
// buttons under the title may come late (they wait for the member's check-ins),
// but their room is kept, so the facts and their map link below stay put; so is
// the room for "First time?" when signed out. And "Get the app" is there from
// the first moment, or not at all (src/lib/first-paint.ts).
import { spawn } from "node:child_process";
import type { Browser, Page } from "@playwright/test";
import { admin, checkInAs, createEvent, createUser, SEEDED } from "./support/db";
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

for (const [when, times] of [
  ["on event day", { open: true }],
  ["before event day", { startMin: 5000, endMin: 5120 }],
] as const) {
  test(`a member who said they're going: the line about it moves nothing, on load or on a tap, ${when}`, async ({ page }) => {
    const event = await createEvent({ ...times, location: "BBB 1670" });
    await admin.from("events").update({ description: "Bring a friend." }).eq("id", event.id).throwOnError();
    await signIn(page, await createUser(), "/");
    // Where everything under the button is, at every frame once it has all arrived.
    await page.addInitScript(() => {
      const places = new Set<string>();
      Object.assign(window, { places });
      const look = () => {
        const parts = ["main article dl", "main article p.whitespace-pre-line", "main [data-testid=event-actions]", "footer"].map((s) => document.querySelector(s));
        const button = document.querySelector("main [data-testid=primary-actions] button");
        if (button && parts.every(Boolean)) places.add(parts.map((el) => Math.round(el!.getBoundingClientRect().top + scrollY)).join(" "));
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    const places = () => page.evaluate(() => [...(window as unknown as { places: Set<string> }).places]);
    const line = page.locator("main").getByText("Only officers can see RSVPs");

    await page.goto(`/events/${event.id}`);
    await page.getByRole("button", { name: "I’m going" }).click();
    await expect(line).toContainText("You're on the list.");
    await page.waitForTimeout(300);
    expect(await places(), "tapping it").toHaveLength(1);

    await page.reload();
    await expect(line).toContainText("You said you're going.");
    await page.waitForTimeout(300);
    expect(await places(), "coming back").toHaveLength(1);
  });
}

/** Home's list is cached: an officer's save refreshes it, so there's an event to go to. */
async function eventOnHome(browser: Browser) {
  const event = await createEvent({ open: true });
  const officer = await browser.newPage();
  await signIn(officer, SEEDED.officer, `/officer/events/${event.id}?tab=details`);
  await officer.getByLabel("Location").fill("BBB 1690");
  await officer.getByRole("button", { name: "Save changes" }).click();
  await expect(officer.getByText("Saved!")).toBeVisible();
  await officer.close();
}

test("Home, a member who said they're going: nothing moves, on a tap or coming back", async ({ page, browser }) => {
  await eventOnHome(browser);
  await signIn(page, await createUser(), "/");
  // Where every section and the footer are, at every frame once the member's part has arrived.
  await page.addInitScript(() => {
    const places = new Set<string>();
    Object.assign(window, { places });
    const look = () => {
      if (document.querySelector("main [data-testid=member-hero] button"))
        places.add([...document.querySelectorAll("main section, footer")].map((el) => Math.round(el.getBoundingClientRect().top + scrollY)).join(" "));
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  const places = () => page.evaluate(() => [...(window as unknown as { places: Set<string> }).places]);
  const hero = page.getByTestId("member-hero");
  const going = hero.getByRole("button", { name: "You’re going" });

  await page.goto("/");
  await hero.getByRole("button", { name: "I’m going" }).click();
  await expect(going).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(300);
  expect(await places(), "tapping it").toHaveLength(1);

  await page.reload();
  await expect(going).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(300);
  expect(await places(), "coming back").toHaveLength(1);
  await expect(hero).not.toContainText("Only officers can see RSVPs"); // the button says it all
});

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

test("Home: “You’re going” is readable over the picture, on the same solid background as “View Events”", async ({ page, browser }) => {
  await eventOnHome(browser);
  await signIn(page, await createUser(), "/");
  const hero = page.getByTestId("member-hero");
  await hero.getByRole("button", { name: "I’m going" }).click();
  const going = hero.getByRole("button", { name: "You’re going" });
  await expect(going).toBeEnabled();
  const text = await going.evaluate((el) => {
    const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    c.fillStyle = getComputedStyle(el).color;
    c.fillRect(0, 0, 1, 1);
    return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
  });
  for (const width of isPhone(page) ? [390, 320] : [1280]) {
    await page.setViewportSize({ width, height: 844 });
    // The button without its words, inside its border: every pixel behind the text.
    await going.evaluate((el) => el.style.setProperty("color", "transparent", "important"));
    await going.evaluate((el) => el.querySelectorAll("svg").forEach((s) => (s.style.visibility = "hidden")));
    await page.waitForTimeout(300);
    const png = (await going.screenshot()).toString("base64");
    await going.evaluate((el) => {
      el.style.removeProperty("color");
      el.querySelectorAll("svg").forEach((s) => (s.style.visibility = ""));
    });
    const worst = await page.evaluate(
      async ({ png, text }) => {
        const img = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0))]));
        const c = new OffscreenCanvas(img.width, img.height).getContext("2d")!;
        c.drawImage(img, 0, 0);
        const m = Math.round(img.height * 0.2);
        const { data } = c.getImageData(m, m, img.width - 2 * m, img.height - 2 * m);
        const lum = (rgb: number[]) => {
          const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const t = lum(text);
        let low = 21;
        for (let i = 0; i < data.length; i += 4) {
          const b = lum([data[i], data[i + 1], data[i + 2]]);
          low = Math.min(low, (Math.max(t, b) + 0.05) / (Math.min(t, b) + 0.05));
        }
        return low;
      },
      { png, text },
    );
    expect(worst, `contrast at ${width}`).toBeGreaterThanOrEqual(4.5);
  }
});
