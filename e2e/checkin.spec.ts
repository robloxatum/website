// 2. Check-in: officer opens it; members check in by code and by QR URL; wrong-code
//    rate limit; closed and ended events refuse; the Present page count is live,
//    and can be hidden (remembered on the device; H toggles it too).
import { admin, attendanceCount, checkInAs, clientAs, createEvent, createUser, SEEDED } from "./support/db";
import { expect, signIn, test } from "./support/fixtures";

const codeBox = (page: import("@playwright/test").Page) => page.getByLabel("Enter the 5-letter code");

test("officer opens check-in; a member checks in by typing the code", async ({ page, browser }) => {
  const event = await createEvent({ open: false });
  const officer = await browser.newPage({ viewport: page.viewportSize()! });
  await signIn(officer, SEEDED.officer, `/officer/events/${event.id}`);
  await expect(officer.getByText(event.code)).toBeVisible();
  await officer.getByRole("button", { name: "Open check-in" }).click();
  await expect(officer.getByText(/^Open · closes/)).toBeVisible();
  await officer.close();

  const member = await createUser({ nickname: "Cody" });
  await signIn(page, member, "/checkin");
  await expect(page.getByText("Hey Cody!")).toBeVisible();
  await codeBox(page).fill(event.code.toLowerCase());
  await expect(page.getByRole("heading", { name: "You're checked in!" })).toBeVisible();
  await expect(page.getByText(event.title)).toBeVisible();
  expect(await attendanceCount(event.id)).toBe(1);

  // Again: already on the list.
  await page.goto("/checkin");
  await codeBox(page).fill(event.code);
  await expect(page.getByRole("heading", { name: "Already checked in" })).toBeVisible();
});

test("the QR URL checks in straight away, and drops the code from the URL", async ({ page }) => {
  const event = await createEvent({ open: true });
  const member = await createUser();
  await signIn(page, member, `/checkin?code=${event.code}`);
  await expect(page.getByRole("heading", { name: "You're checked in!" })).toBeVisible();
  await expect(page).toHaveURL(/\/checkin$/);
  expect(await attendanceCount(event.id)).toBe(1);
});

test("signed out, the QR URL goes to sign-in and keeps the code", async ({ page }) => {
  const event = await createEvent({ open: true });
  await page.goto(`/checkin?code=${event.code}`);
  await expect(page).toHaveURL(new RegExp(`/login\\?next=${encodeURIComponent(`/checkin?code=${event.code}`).replace(/[?]/g, "\\?")}`));
});

test("wrong codes are rate limited after 10 tries", async ({ page }) => {
  const member = await createUser();
  const c = await clientAs(member);
  for (let i = 0; i < 9; i++) await c.rpc("check_in", { p_code: "ZZZZZ" });
  await signIn(page, member, "/checkin");
  await codeBox(page).fill("ZZZZZ");
  await expect(page.getByRole("heading", { name: "That code didn't work" })).toBeVisible();
  await page.getByRole("button", { name: "Try another code" }).click();
  // Even a right code is refused now.
  const event = await createEvent({ open: true });
  await codeBox(page).fill(event.code);
  await expect(page.getByRole("heading", { name: "Too many tries" })).toBeVisible();
  expect(await attendanceCount(event.id)).toBe(0);
});

test("regression: a parallel burst of wrong codes can't get past the 10-try limit", async () => {
  // Through the real API, all at once. Before the per-member lock, attempts
  // that ran side by side each counted the failures before any of them were
  // saved, so more than 10 got a real guess.
  const member = await createUser();
  const c = await clientAs(member);
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const results = await Promise.all(Array.from({ length: 150 }, (_, i) => c.rpc("check_in", { p_code: `ZZZ${letters[i % 24]}${letters[Math.floor(i / 24)]}` })));
  const statuses = results.map((r) => r.data?.status ?? r.error?.message);
  expect(statuses.filter((s) => s === "invalid_code"), JSON.stringify(statuses)).toHaveLength(10);
  expect(statuses.filter((s) => s === "rate_limited")).toHaveLength(140);
  const event = await createEvent({ open: true });
  expect((await c.rpc("check_in", { p_code: event.code })).data?.status).toBe("rate_limited");
  expect(await attendanceCount(event.id)).toBe(0);
});

test("closed and ended events refuse check-in", async ({ page }) => {
  const closed = await createEvent({ open: false });
  const ended = await createEvent({ open: true, startMin: -120, endMin: -5 });
  const member = await createUser();
  await signIn(page, member, "/checkin");
  await codeBox(page).fill(closed.code);
  await expect(page.getByRole("heading", { name: "Check-in is closed" })).toBeVisible();
  await page.getByRole("button", { name: "Try another code" }).click();
  await codeBox(page).fill(ended.code);
  await expect(page.getByRole("heading", { name: "Check-in is closed" })).toBeVisible();
  expect(await attendanceCount(closed.id)).toBe(0);
  expect(await attendanceCount(ended.id)).toBe(0);
});

test("the Present page count updates live as members check in", async ({ page }) => {
  const event = await createEvent({ open: true, capacity: 30 });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/present`);
  const count = page.locator("p[aria-live=polite]").filter({ hasText: /^\d+$/ });
  await expect(count).toHaveText("0");
  expect(await checkInAs(await createUser(), event.code)).toBe("ok");
  // Well inside the 15 s fallback poll: this is the Realtime broadcast.
  await expect(count).toHaveText("1", { timeout: 8_000 });
  expect(await checkInAs(await createUser(), event.code)).toBe("ok");
  await expect(count).toHaveText("2", { timeout: 8_000 });
});

test("the Present page count can be hidden and shown; the choice survives a reload", async ({ page }) => {
  const event = await createEvent({ open: true, capacity: 30 });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/present`);
  const main = page.getByRole("main");
  const number = main.locator("p[aria-live=polite]");
  const label = main.getByText("of 30 checked in", { exact: true });
  const bar = main.getByRole("progressbar");
  // The QR is drawn after hydration: from then on the saved choice is applied.
  const loaded = () => expect(main.getByRole("img", { name: /^QR code for / })).toBeVisible();
  const expectShown = async () => {
    await expect(number).toHaveText("0");
    await expect(label).toBeVisible();
    await expect(bar).toBeVisible();
    await expect(main.getByRole("button", { name: "Hide count" })).toBeVisible();
  };
  // Gone from the page, not just invisible.
  const expectHidden = async () => {
    await expect(main.getByRole("button", { name: "Show count" })).toBeVisible();
    await expect(number).toHaveCount(0);
    await expect(label).toHaveCount(0);
    await expect(bar).toHaveCount(0);
  };

  await loaded();
  await expectShown(); // the default
  await main.getByRole("button", { name: "Hide count" }).click();
  await expectHidden();

  await page.reload();
  await loaded();
  await expectHidden();

  await main.getByRole("button", { name: "Show count" }).click();
  await expectShown();
  await page.reload();
  await loaded();
  await expectShown();

  // H toggles it, but not while typing in a field.
  await page.keyboard.press("h");
  await expectHidden();
  await page.keyboard.press("H");
  await expectShown();
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.id = "typing";
    document.querySelector("main")!.append(input);
  });
  await page.locator("#typing").press("h");
  await expectShown();
});

test("Present QR changes the code every minute; one replaced under 3 minutes ago still works", async ({ page, browser }) => {
  const event = await createEvent({ open: true });
  const old = () => admin.from("event_codes").update({ issued_at: new Date(Date.now() - 61_000).toISOString() }).eq("event_id", event.id);
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/present`);
  // Fresh: it stays.
  await expect(page.getByLabel(`Code ${event.code.split("").join(" ")}`)).toBeVisible();
  await expect(page.getByText("The code changes every minute.")).toBeVisible();

  // A minute old: the next look replaces it, code and QR together (it looks every 10 seconds).
  await old();
  const current = async () => (await admin.from("event_codes").select("code").eq("event_id", event.id).single()).data!.code as string;
  await expect.poll(current, { timeout: 15_000 }).not.toBe(event.code);
  const next = await current();
  await expect(page.getByLabel(`Code ${next.split("").join(" ")}`)).toBeVisible();
  await expect(page.getByRole("img", { name: new RegExp(`^QR code for .*code=${next}$`) })).toBeVisible();

  // Someone who scanned just before the change still gets in, and so does the new code.
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await signIn(phone, await createUser(), `/checkin?code=${event.code}`);
  await expect(phone.getByRole("heading", { name: "You're checked in!" })).toBeVisible();
  await phone.close();
  expect(await checkInAs(await createUser(), next)).toBe("ok");

  // The officer's event page shows the same code.
  const officer = await browser.newPage({ viewport: page.viewportSize()! });
  await signIn(officer, SEEDED.officer, `/officer/events/${event.id}?tab=checkin`);
  await expect(officer.getByText(next, { exact: true })).toBeVisible();
  await old();
  await expect.poll(current, { timeout: 15_000 }).not.toBe(next);
  await expect(officer.getByText(await current(), { exact: true })).toBeVisible({ timeout: 15_000 });
  await officer.close();
});

test("an archived event's code answers like a wrong code", async ({ page }) => {
  const event = await createEvent({ open: true, title: "Hidden night" });
  await admin.from("events").update({ state: "archived" }).eq("id", event.id);
  await signIn(page, await createUser(), "/checkin");
  await codeBox(page).fill(event.code);
  await expect(page.getByRole("heading", { name: "That code didn't work" })).toBeVisible();
  await expect(page.getByText("Hidden night")).toHaveCount(0);
});
