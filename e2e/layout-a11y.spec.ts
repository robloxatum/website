// 10. Layout: at 390, 768, 1024, 1280 and 1440px nothing overflows sideways or
//     sits under a fixed bar. 11. Accessibility: axe, no serious/critical issues.
// Every page from the flows above, as the visitor who'd see it, with a live
// event (checked in, two game servers posted, RSVP'd) and an announcement showing.
import { admin, checkInAs, createEvent, createUser, rsvpAs, SEEDED, type TestEvent, type TestUser } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, signIn, test } from "./support/fixtures";

let live: TestEvent;
let member: TestUser;

test.beforeAll(async () => {
  live = await createEvent({ title: "Layout Check Game Night With A Rather Long Title To Wrap", open: true, capacity: 40 });
  member = await createUser({ fullName: "Lena Layout", nickname: "Lena" });
  expect(await checkInAs(member, live.code)).toBe("ok");
  await rsvpAs(member, live.id);
  const { error: serversError } = await admin.from("event_game_servers").insert([
    { event_id: live.id, url: "https://www.roblox.com/share?code=layout&type=Server", label: "Server 1", position: 0, is_full: false },
    { event_id: live.id, url: "https://www.roblox.com/share?code=layout2&type=Server", label: "Overflow with a longer label", position: 1, is_full: true },
  ]);
  expect(serversError).toBeNull();
  await admin.from("announcements").delete().not("id", "is", null);
  await admin.from("announcements").insert({ message: "Game night moved to BBB 1670 tonight, bring a friend!", link: "/events", style: "urgent" });
});

test.afterAll(async () => {
  await admin.from("announcements").delete().not("id", "is", null);
});

async function check(page: import("@playwright/test").Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await expectLayoutOk(page, path);
  await expectAccessible(page, path);
  // Officer sections with a "How it works": open it and look again.
  const intro = page.locator("summary", { hasText: "How it works" }).filter({ visible: true }).first();
  if (await intro.count()) {
    await intro.click();
    await expectLayoutOk(page, `${path} (How it works open)`);
    await expectAccessible(page, `${path} (How it works open)`);
  }
}

const PUBLIC = ["/", "/join", "/events", "EVENT", "/links", "/get-involved", "/privacy", "/terms", "/about", "/login", "/install", "/this-page-does-not-exist"];
const MEMBER = ["/", "/events", "EVENT", "/checkin", "/play", "/profile", "/join/done", "/officer"];
const OFFICER = [
  "/officer",
  "/officer/events",
  "/officer/events/new",
  "/officer/events/EVENT?tab=checkin",
  "/officer/events/EVENT?tab=raffle",
  "/officer/events/EVENT?tab=polls",
  "/officer/events/EVENT?tab=teams",
  "/officer/events/EVENT?tab=questions",
  "/officer/events/EVENT?tab=attendance",
  "/officer/events/EVENT?tab=details",
  "/officer/members",
  "/officer/announcement",
  "/officer/involved",
  "/officer/tabling",
  "/officer/content",
  "/officer/analytics",
  "/officer/flyer",
  "/officer/events/EVENT/present",
];
const path = (p: string) => (p === "EVENT" ? `/events/${live.id}` : p.replace("EVENT", live.id));

test.describe("visitor", () => {
  for (const p of PUBLIC) test(p, async ({ page }) => check(page, path(p)));
});

test.describe("member", () => {
  for (const p of MEMBER) {
    test(p, async ({ page }) => {
      await signIn(page, member, "/");
      await check(page, path(p));
    });
  }
  test("check-in result screen", async ({ page }) => {
    await signIn(page, member, `/checkin?code=${live.code}`);
    await expect(page.getByRole("heading", { name: "Already checked in" })).toBeVisible();
    await expectLayoutOk(page, "check-in result");
    await expectAccessible(page, "check-in result");
  });
});

test.describe("new member", () => {
  test("/welcome", async ({ page }) => {
    await signIn(page, await createUser({ onboarded: false, fullName: "Wes Welcome" }), "/");
    await expect(page).toHaveURL(/\/welcome/);
    await page.waitForLoadState("networkidle");
    await expectLayoutOk(page, "/welcome");
    await expectAccessible(page, "/welcome");
  });
});

test.describe("officer", () => {
  for (const p of OFFICER) {
    test(p, async ({ page }) => {
      await signIn(page, SEEDED.officer, "/");
      await check(page, path(p));
    });
  }
});

test("a title that is one very long word doesn't stretch the event lists", async ({ page }) => {
  await createEvent({ title: "W".repeat(120), startMin: 60 * 24 * 20, endMin: 60 * 24 * 20 + 60 });
  await signIn(page, SEEDED.officer, "/officer/events");
  for (const p of ["/officer/events", "/officer", "/events"]) {
    await page.goto(p);
    await page.waitForLoadState("networkidle");
    await expectLayoutOk(page, `${p} with a very long word`);
  }
});

test("phones: attendance fits as a list, and the keyboard can scroll the RSVP table", async ({ page }) => {
  const event = await createEvent({ title: "Late Night" });
  const wide = await createUser({ fullName: "Maximiliana Featherstonehaugh", nickname: "Maximiliana" });
  // 10:45 PM in Ann Arbor: a two-digit hour is the widest the time gets.
  const at = "2026-12-02T03:45:00Z";
  expect((await admin.from("attendance").insert({ event_id: event.id, user_id: wide.id, checked_in_at: at })).error).toBeNull();
  await rsvpAs(wide, event.id);

  await page.setViewportSize({ width: 320, height: 700 });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=attendance`);
  const list = page.getByRole("list", { name: "Attendance" });
  await expect(list.getByText(/10:45 PM$/)).toBeVisible();
  await list.scrollIntoViewIfNeeded();
  await expect(list.getByRole("button", { name: /^Left: / })).toBeInViewport({ ratio: 1 });
  for (const name of ["RSVP table"]) {
    const table = page.getByRole("region", { name });
    expect(await table.evaluate((el) => el.scrollWidth > el.clientWidth), `${name} is wider than the screen`).toBe(true);
    await table.focus();
    await expect(table).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => table.evaluate((el) => el.scrollLeft), { message: `${name} scrolls` }).toBeGreaterThan(0);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expectLayoutOk(page, "attendance tab with a late check-in");
  await expectAccessible(page, "attendance tab with a late check-in");
});

test("analytics on a phone: no chart tooltip reaches past the chart, wherever its point is", async ({ page }) => {
  for (let i = 1; i <= 6; i++) {
    const past = await createEvent({ title: `A Past Event With Quite A Long Title Number ${i}`, startMin: -60 * 24 * i - 120, endMin: -60 * 24 * i });
    const { error } = await admin.from("attendance").insert({ event_id: past.id, user_id: member.id });
    expect(error).toBeNull();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, SEEDED.officer, "/officer/analytics");
  const points = page.getByRole("list", { name: /Check-ins per event/ });
  await expect(points.getByRole("link").first()).toBeVisible(); // the list itself has no height
  const { tips, outside } = await points.evaluate((ol) => {
    const chart = ol.parentElement!.getBoundingClientRect();
    const rects = [...ol.querySelectorAll("a > span:last-child")].map((t) => t.getBoundingClientRect());
    return { tips: rects.length, outside: rects.filter((r) => r.left < chart.left - 1 || r.right > chart.right + 1).length };
  });
  expect(tips).toBeGreaterThanOrEqual(6);
  expect(outside).toBe(0);
});
