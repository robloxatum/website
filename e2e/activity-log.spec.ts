// The owner's activity log: exports, officer changes, hand-added attendance and
// here/left marks, one row each. Officers never see it.
import { checkInAs, createEvent, createUser, SEEDED } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, signIn, test } from "./support/fixtures";

test("exports and here/left marks are on the event's log; everything is on Members", async ({ page, browser }) => {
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

  const context = await browser.newContext({ viewport: page.viewportSize()! });
  const owner = await context.newPage();
  await signIn(owner, SEEDED.owner, `/officer/events/${ev.id}?tab=attendance`);
  await owner.getByText("Activity log (2)").click();
  await expect(owner.getByText(`Marked as left: Annie Logg (${ann.uniqname})`)).toBeVisible();
  await expect(owner.getByText("Attendance exported")).toBeVisible();

  await owner.goto("/officer/members");
  await owner.getByText("Activity log", { exact: true }).click();
  const rows = owner.locator("details", { hasText: "Activity log" }).getByRole("listitem");
  await expect(rows.nth(0)).toContainText("Full backup downloaded");
  await expect(rows.nth(1)).toContainText("Member list exported");
  await expect(rows.nth(2)).toContainText(`Attendance exported · ${title}`);
  await expect(rows.nth(3)).toContainText(`Marked as left: Annie Logg (${ann.uniqname}) · ${title}`);
  await expectLayoutOk(owner, "members with activity log");
  await expectAccessible(owner, "members with activity log");
  await context.close();
});
