// The owner's activity log: exports, officer changes, hand-added attendance and
// here/left marks, event edits and the rest, one row each. Officers never see it.
import { admin, checkInAs, createEvent, createUser, SEEDED, userByUniqname } from "./support/db";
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

test("event edits, check-in, announcements and deleted wheels are logged, and filtered by person and event", async ({ page, browser }) => {
  test.slow();
  const title = `Edited night ${Date.now()}`;
  const ev = await createEvent({ title, startMin: -30, endMin: 30 });
  const { data: wheel } = await admin.from("raffle_wheels").insert({ event_id: ev.id, name: "Oops wheel" }).select("id").single();
  page.on("dialog", (d) => void d.accept()); // every "are you sure?"

  // An officer does it all with the site's own buttons.
  await signIn(page, SEEDED.officer, `/officer/events/${ev.id}?tab=details`);
  await page.getByLabel("Title").fill(`${title} B`);
  await page.getByLabel("Location").fill("");
  await page.getByLabel("Description").fill("Bring a laptop");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved!")).toBeVisible();
  await page.goto(`/officer/events/${ev.id}?tab=checkin`);
  await page.getByRole("button", { name: "Open check-in" }).click();
  await page.getByRole("button", { name: "Close check-in" }).click();
  await expect(page.getByRole("button", { name: "Open check-in" })).toBeVisible();
  await page.getByRole("button", { name: "Extend 30 min" }).click();
  await expect.poll(async () => (await admin.from("events").select("ends_at").eq("id", ev.id).single()).data!.ends_at).not.toBe(ev.ends_at);
  await page.goto(`/officer/events/${ev.id}?tab=raffle`);
  await page.getByRole("button", { name: "Delete the Oops wheel wheel" }).click();
  await expect.poll(async () => (await admin.from("raffle_wheels").select("id").eq("id", wheel!.id)).data).toEqual([]);
  await page.goto("/officer/announcement");
  await page.getByLabel(/Message/).fill(`${title} moved`);
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Published. It's showing on the site now.")).toBeVisible();
  await page.getByRole("button", { name: "Clear" }).click();
  await expect(page.getByText("Cleared. The banner is gone.")).toBeVisible();

  const context = await browser.newContext({ viewport: page.viewportSize()! });
  const owner = await context.newPage();
  await signIn(owner, SEEDED.owner, "/officer/activity");
  const rows = owner.getByRole("list", { name: "Activity" }).locator("> li");
  await expect(rows.nth(0)).toContainText("Announcement cleared");
  await expect(rows.nth(1)).toContainText(`Announcement published“${title} moved”`);
  await expect(rows.nth(2)).toContainText(`Raffle wheel deleted · Oops wheel · ${title} B`);

  // By event.
  await owner.getByLabel("Event", { exact: true }).selectOption(ev.id);
  await owner.getByRole("button", { name: "Show" }).click();
  await expect(owner).toHaveURL(new RegExp(`event=${ev.id}`));
  await expect(rows).toHaveCount(5);
  for (const [i, text] of ["Raffle wheel deleted", "Event edited", "Check-in closed", "Check-in opened", "Event edited"].entries()) {
    await expect(rows.nth(i)).toContainText(text);
  }
  await expect(rows.nth(1).getByRole("listitem")).toHaveText([/^Ends: .+ → .+$/]);
  await expect(rows.nth(4).getByRole("listitem")).toHaveText([`Title: ${title} → ${title} B`, "Location: BBB 1670 → none", "Description changed"]);
  await expectLayoutOk(owner, "filtered activity log");
  await expectAccessible(owner, "filtered activity log");

  // By type too: the event stays picked.
  await owner.getByRole("navigation", { name: "Filter by type" }).getByRole("link", { name: "Raffle" }).click();
  await expect(rows).toHaveCount(1);
  await expect(owner.getByLabel("Event", { exact: true })).toHaveValue(ev.id);

  // And by person: the officer did this, the owner didn't.
  const ids = { officer: (await userByUniqname(SEEDED.officer)).id, owner: (await userByUniqname(SEEDED.owner)).id };
  await owner.getByLabel("Done by").selectOption(ids.officer);
  await owner.getByRole("button", { name: "Show" }).click();
  await expect(owner).toHaveURL(new RegExp(`type=raffle&who=${ids.officer}&event=${ev.id}`));
  await expect(rows).toHaveCount(1);
  await owner.goto(`/officer/activity?who=${ids.owner}&event=${ev.id}`);
  await expect(owner.getByText("Nothing matches these filters.")).toBeVisible();
  await owner.getByRole("link", { name: "Clear" }).click();
  await expect(owner).toHaveURL(/\/officer\/activity$/);
  await expect(owner.getByLabel("Event", { exact: true })).toHaveValue("");
  await expect(rows.nth(0)).toBeVisible();
  // Nonsense in the address is ignored.
  await owner.goto("/officer/activity?who=me&event=1&before=x");
  await expect(rows.nth(0)).toBeVisible();

  // Deleted: gone from the site, still on the log.
  await page.goto(`/officer/events/${ev.id}?tab=details`);
  await page.getByRole("button", { name: "Delete event" }).click();
  await expect(page).toHaveURL(/\/officer$/);
  await owner.goto(`/officer/activity?event=${ev.id}`);
  await expect(rows).toHaveCount(6);
  await expect(rows.nth(0)).toContainText(`Event deleted · ${title} B`);
  await context.close();
});
