// The owner's activity log: exports, officer changes, hand-added attendance and
// here/left marks, one row each. Officers never see it.
import { checkInAs, createEvent, createUser, SEEDED } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, isPhone, signIn, test } from "./support/fixtures";

test("exports and here/left marks are on the event's log; everything is on its own page, by type", async ({ page, browser }) => {
  const title = `Log night ${Date.now()}`;
  const ann = await createUser({ fullName: "Annie Logg" });
  const ev = await createEvent({ open: true, title });
  expect(await checkInAs(ann, ev.code)).toBe("ok");

  // An officer marks someone as left, and exports.
  await signIn(page, SEEDED.officer, `/officer/events/${ev.id}?tab=attendance`);
  await page.getByRole("button", { name: "Left: Annie Logg" }).click();
  await expect(page.getByRole("button", { name: "Left: Annie Logg" })).toHaveAttribute("aria-pressed", "true");
  expect((await page.request.get(`/officer/events/${ev.id}/attendance.csv`)).status()).toBe(200);
  expect((await page.request.get("/officer/members.csv")).status()).toBe(200);
  expect((await page.request.get("/officer/backup.zip")).status()).toBe(200);
  await expect(page.getByText(/Activity log/)).toHaveCount(0);
  await page.goto("/officer/members");
  await expect(page.getByRole("heading", { level: 1, name: "Members" })).toBeVisible();
  await expect(page.getByText(/Activity log/)).toHaveCount(0);
  await page.goto("/officer/activity");
  await expect(page.getByText("Only the club's owner can see the activity log.")).toBeVisible();
  await expect(page.getByRole("list", { name: "Activity" })).toHaveCount(0);

  const context = await browser.newContext({ viewport: page.viewportSize()! });
  const owner = await context.newPage();
  await signIn(owner, SEEDED.owner, `/officer/events/${ev.id}?tab=attendance`);
  await owner.getByText("Activity log (2)").click();
  await expect(owner.getByText(`Marked as left: Annie Logg (${ann.uniqname})`)).toBeVisible();
  await expect(owner.getByText("Attendance exported")).toBeVisible();

  await owner.goto("/officer/members");
  await expect(owner.getByRole("heading", { level: 1, name: "Members" })).toBeVisible();
  await expect(owner.getByRole("list", { name: "Activity" })).toHaveCount(0); // no longer under the members
  if (isPhone(page)) await owner.getByRole("button", { name: "More", exact: true }).click();
  await owner.getByRole("link", { name: "Activity log" }).filter({ visible: true }).click();
  await expect(owner).toHaveURL(/\/officer\/activity$/);
  const rows = owner.getByRole("list", { name: "Activity" }).getByRole("listitem");
  await expect(rows.nth(0)).toContainText("Full backup downloaded");
  await expect(rows.nth(1)).toContainText("Member list exported");
  await expect(rows.nth(2)).toContainText(`Attendance exported · ${title}`);
  await expect(rows.nth(3)).toContainText(`Marked as left: Annie Logg (${ann.uniqname}) · ${title}`);
  await expectLayoutOk(owner, "activity log");
  await expectAccessible(owner, "activity log");

  // By type.
  const types = owner.getByRole("navigation", { name: "Filter by type" });
  await types.getByRole("link", { name: "Here / Left" }).click();
  await expect(types.getByRole("link", { name: "Here / Left" })).toHaveAttribute("aria-current", "page");
  await expect(rows.nth(0)).toContainText(`Marked as left: Annie Logg (${ann.uniqname}) · ${title}`);
  await expect(rows.filter({ hasText: /exported|downloaded/ })).toHaveCount(0);
  await types.getByRole("link", { name: "Exports" }).click();
  await expect(rows.nth(0)).toContainText("Full backup downloaded");
  await expect(rows.filter({ hasText: "Marked as" })).toHaveCount(0);
  await context.close();
});
