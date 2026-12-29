// Festival mode: officers run a tabling session and see its count on their phones;
// the big screen is public, fills one screen with the QR code and has no count.
import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { clientAs, createUser, localSql, SEEDED } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, isPhone, signIn, test } from "./support/fixtures";

const clean = () => void localSql("delete from private.tabling_sessions");
test.beforeEach(clean);
test.afterAll(clean);

async function shot(page: Page, name: string, fullPage = false) {
  if (!process.env.SHOTS) return;
  mkdirSync("design/exports/festival-mode", { recursive: true });
  await page.screenshot({ path: `design/exports/festival-mode/${name}.png`, fullPage });
}
const signUp = async (label: string) => {
  const client = await clientAs(await createUser({ onboarded: false }));
  expect((await client.rpc("finish_sign_up", { p_label: label })).error).toBeNull();
};

test("an officer starts a session, sees sign-ups live and ends it", async ({ page, browser }) => {
  test.slow();
  const kind = isPhone(page) ? "phone" : "desktop";
  const name = `E2E Fest ${randomUUID().slice(0, 6)}`;
  const label = name.toLowerCase().replaceAll(" ", "-");
  await signIn(page, SEEDED.officer, "/officer/tabling");
  await expect(page.getByText("None yet.")).toBeVisible();
  const start = page.getByRole("button", { name: "Start", exact: true });
  await expect(start).toBeDisabled();
  await page.getByLabel("Label").fill("unknown");
  await start.click();
  await expect(page.getByRole("alert").filter({ hasText: "Pick another." })).toBeVisible();
  await page.getByLabel("Label").fill(name);
  await expect(page.getByText(`It'll be ${label}.`)).toBeVisible();
  await start.click();
  const session = page.getByRole("region", { name: label, exact: true });
  await expect(session.getByRole("status")).toHaveText("0sign-ups");

  // The laptop at the table: signed out, one big code with the label, no count.
  const laptop = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  const link = await session.getByRole("link", { name: "Open the big screen" }).getAttribute("href");
  await laptop.goto(new URL(link!).pathname + new URL(link!).search);
  const qr = laptop.getByRole("img", { name: /^QR code to join/ });
  expect(new URL((await qr.getAttribute("data-link"))!).search).toBe(`?src=${label}`);
  expect(new URL((await qr.getAttribute("data-link"))!).pathname).toBe("/join");
  // Typed instead of scanned: the same address, so it counts for this table too.
  await expect(laptop.getByTestId("address")).toHaveText((await qr.getAttribute("data-link"))!.replace(/^https?:\/\//, ""));

  // Someone scans it and signs up in that tab.
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(`/join?src=${label}`);
  await visitor.waitForLoadState("networkidle");
  await signIn(visitor, await createUser({ onboarded: false }), "/events");
  await visitor.getByRole("button", { name: "Let's go" }).click();
  await expect(visitor).toHaveURL(/\/events$/);
  await visitor.context().close();
  await expect(session.getByRole("status")).toHaveText("1sign-up", { timeout: 15_000 });
  for (let i = 0; i < 3; i++) await signUp(label);
  await expect(session.getByRole("status")).toHaveText("4sign-ups", { timeout: 15_000 });
  await expect(laptop.getByText(/sign-up/)).toHaveCount(0);
  await laptop.context().close();

  await expectLayoutOk(page, "tabling");
  await expectAccessible(page, "tabling");
  await page.evaluate(() => scrollTo(0, 0));
  await shot(page, `officer-count-${kind}`);

  // A second table, with one sign-up: once it's over, its count isn't named.
  await page.getByLabel("Label").fill(`${label}-b`);
  await start.click();
  const other = page.getByRole("region", { name: `${label}-b` });
  await expect(other).toBeVisible();
  await signUp(`${label}-b`);
  for (const [s, l] of [[session, label], [other, `${label}-b`]] as const) {
    await expect(s.getByRole("status")).not.toHaveText(/^0/, { timeout: 15_000 });
    await s.getByRole("button", { name: "End session" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "End session" }).click();
    await expect(page.getByRole("region", { name: l, exact: true })).toHaveCount(0);
  }
  const past = page.getByRole("region", { name: "Past sessions" }).getByRole("listitem");
  await expect(past.filter({ hasText: "4 sign-ups" })).toHaveCount(1);
  await expect(past.filter({ hasText: "Fewer than 3 sign-ups" })).toHaveCount(1);
  await shot(page, `officer-past-${kind}`, true);
});

test("the big screen: public, fits one screen at every size, keeps the screen awake", async ({ page }) => {
  test.skip(isPhone(page), "sets its own screen sizes");
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "wakeLock", {
      value: { request: async () => ((window as unknown as { awake: boolean }).awake = true, { release: async () => {} }) },
    });
  });
  for (const [name, width, height] of [
    ["laptop", 1280, 800],
    ["big-screen", 1920, 1080],
    ["small-laptop", 1024, 768],
    ["tablet", 820, 1180],
    ["phone", 375, 667],
    ["phone-sideways", 844, 390],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/table?src=winterfest-27");
    const qr = page.getByRole("img", { name: /^QR code to join/ });
    for (const part of [qr, page.getByRole("heading", { name: "Join Roblox at UM" }), page.getByRole("link", { name: "Exit" }), page.getByText("Scan to sign up"), page.getByTestId("address")]) {
      await expect(part).toBeVisible();
      const b = (await part.boundingBox())!;
      expect(b.x >= 0 && b.y >= 0 && b.x + b.width <= width + 0.5 && b.y + b.height <= height + 0.5, `${name}: on screen ${JSON.stringify(b)}`).toBe(true);
    }
    const heading = (await page.getByRole("heading", { name: "Join Roblox at UM" }).boundingBox())!;
    expect(heading.y, `${name}: the title is clear of the top bar`).toBeGreaterThanOrEqual((await page.getByRole("link", { name: "Exit" }).boundingBox())!.y + 44);
    expect((await qr.boundingBox())!.width, `${name}: a big code`).toBeGreaterThan(Math.min(width, height) * 0.5);
    expect(
      await page.getByText("at UM", { exact: true }).evaluate((el) => el.getClientRects().length),
      `${name}: "at UM" on one line`,
    ).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollHeight), `${name}: no scrolling`).toBeLessThanOrEqual(height);
    await expectAccessible(page, `big screen, ${name}`);
    await shot(page, `qr-screen-${name}`);
  }
  expect(await page.evaluate(() => (window as unknown as { awake?: boolean }).awake)).toBe(true);
  // The longest label still fits.
  for (const [width, height] of [[1024, 768], [375, 667], [844, 390]]) {
    await page.setViewportSize({ width, height });
    await page.goto(`/table?src=${"longest-label-".repeat(4).slice(0, 47)}x`);
    const b = (await page.getByTestId("address").boundingBox())!;
    expect(b.x >= 0 && b.x + b.width <= width && b.y + b.height <= height, `long label at ${width}: ${JSON.stringify(b)}`).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  // Without a label it still goes to Join.
  await page.goto("/table");
  await expect(page.getByTestId("address")).toHaveText(/\/join$/);
  expect(new URL((await page.getByRole("img", { name: /^QR code to join/ }).getAttribute("data-link"))!).search).toBe("");
});

test("members can't open Tabling", async ({ page }) => {
  await signIn(page, SEEDED.member, "/officer/tabling");
  await expect(page.getByRole("heading", { name: /Officers only/i })).toBeVisible();
});
