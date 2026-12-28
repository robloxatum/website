// Attendance can't be deleted: the owner removes a check-in with a reason (logged),
// and an event with attendance is cancelled or archived, not deleted.
import { admin, attendanceCount, checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, signIn, test } from "./support/fixtures";

test("the owner removes a check-in with a reason, and it's in the activity log", async ({ page }) => {
  const kai = await createUser({ fullName: "Kai Kent" });
  const lee = await createUser({ fullName: "Lee Lane" });
  const ev = await createEvent({ open: true });
  expect(await checkInAs(kai, ev.code)).toBe("ok");
  expect(await checkInAs(lee, ev.code)).toBe("ok");
  await signIn(page, SEEDED.owner, `/officer/events/${ev.id}?tab=attendance`);

  await page.getByRole("button", { name: "Remove Kai Kent" }).click();
  const dialog = page.getByRole("dialog", { name: "Remove Kai Kent's check-in?" });
  await expect(dialog).toBeVisible();
  await expectAccessible(page, "remove check-in dialog");

  // Esc keeps it; spaces aren't a reason.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Remove Kai Kent" }).click();
  await dialog.getByLabel("Reason").fill("     ");
  await dialog.getByRole("button", { name: "Remove check-in" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Give a reason (3 to 300 characters).");
  expect(await attendanceCount(ev.id)).toBe(2);

  await dialog.getByLabel("Reason").fill("Shared the code, wasn't in the room");
  await dialog.getByRole("button", { name: "Remove check-in" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("tr, ul[aria-label=Attendance] li").filter({ hasText: kai.uniqname })).toHaveCount(0);
  await expect(page.locator("#attendance-heading")).toBeFocused();
  expect(await attendanceCount(ev.id)).toBe(1);

  await page.getByText("Activity log (1)").click();
  await expect(page.getByText(`Check-in removed: Kai Kent (${kai.uniqname})`)).toBeVisible();
  await expect(page.getByText("Reason: Shared the code, wasn't in the room")).toBeVisible();
  await expectLayoutOk(page, "manage event with activity log");
  await expectAccessible(page, "manage event with activity log");
});

test("an event with attendance can't be deleted: cancel, archive and restore instead", async ({ page, browser }) => {
  const mia = await createUser({ fullName: "Mia Moss" });
  const ev = await createEvent({ open: true });
  expect(await checkInAs(mia, ev.code)).toBe("ok");
  page.on("dialog", (d) => d.accept());
  await signIn(page, SEEDED.officer, `/officer/events/${ev.id}?tab=details`);

  await expect(page.getByText("This event can't be deleted, because it has attendance or raffle wins.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete event" })).toHaveCount(0);
  await expect(page.getByText(/Activity log/)).toHaveCount(0); // owner only
  // The database refuses too, even with the secret key.
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  expect((await officer.from("events").delete().eq("id", ev.id)).error?.code).toBe("P0001");
  expect((await admin.from("events").delete().eq("id", ev.id)).error?.code).toBe("P0001");
  expect((await admin.auth.admin.deleteUser(mia.id)).error).not.toBeNull();
  expect(await attendanceCount(ev.id)).toBe(1);

  const visitor = await (await browser.newContext()).newPage();
  try {
    const bar = page.getByTestId("live-count").locator("..");
    await page.getByRole("button", { name: "Cancel event" }).click();
    await expect(bar).toContainText("Cancelled");
    await visitor.goto(`/events/${ev.id}`);
    await expect(visitor.getByText("This event is cancelled.")).toBeVisible();
    await expect(visitor.getByRole("button", { name: /RSVP/ })).toHaveCount(0);
    await visitor.goto("/events");
    await expect(visitor.getByText(ev.title).first()).toBeVisible();

    await page.getByRole("button", { name: "Archive event" }).click();
    await expect(bar).toContainText("Archived");
    // Gone for visitors. A page that was being refreshed at the moment of the save can
    // show the old copy until the second refresh, about 5 seconds later (src/lib/refresh-cache.ts).
    const gone = async (path: string, check: () => Promise<boolean>) => {
      await expect(async () => {
        await visitor.goto(path);
        await expect(visitor.getByRole("heading", { level: 1 })).toBeVisible();
        expect(await check(), `${path} still shows it`).toBe(true);
      }).toPass({ timeout: 10_000, intervals: [250] });
    };
    await gone("/events", async () => (await visitor.getByText(ev.title).count()) === 0);
    await gone(`/events/${ev.id}`, async () => (await visitor.getByText(/Block not found/).count()) > 0);

    // Whoever came still sees it in their attendance.
    const member = await (await browser.newContext()).newPage();
    await signIn(member, mia.uniqname, "/profile");
    await expect(member.getByText(ev.title)).toBeVisible();
    await member.context().close();

    await page.getByRole("button", { name: "Restore event" }).click();
    // Back once the save is done (the button's own label changes while it runs).
    await expect(page.getByRole("button", { name: "Cancel event" })).toBeVisible();
    await visitor.goto(`/events/${ev.id}`);
    await expect(visitor.getByRole("heading", { level: 1 })).toHaveText(ev.title);
    await expect(visitor.getByText("This event is cancelled.")).toHaveCount(0);
  } finally {
    await visitor.context().close();
  }
  expect(await attendanceCount(ev.id)).toBe(1);
});

test("who sees what: Remove and the log are the owner's; Delete only without attendance or wins", async ({ page, browser }) => {
  const kai = await createUser({ fullName: "Kai Kent" });
  const lee = await createUser({ fullName: "Lee Lane" });
  const ev = await createEvent({ open: true });
  expect(await checkInAs(kai, ev.code)).toBe("ok");
  expect(await checkInAs(lee, ev.code)).toBe("ok");
  const owner = await clientAs(await userByUniqname(SEEDED.owner));
  const remove = (userId: string) => owner.rpc("owner_remove_checkin", { p_event_id: ev.id, p_user_id: userId, p_reason: "Wasn't in the room" });
  expect((await remove(kai.id)).error).toBeNull();

  const deleteButton = page.getByRole("button", { name: "Delete event" });
  const ownerPage = await (await browser.newContext()).newPage();
  try {
    // An officer: attendance is listed, with no Remove and no log (there is one).
    await signIn(page, SEEDED.officer, `/officer/events/${ev.id}?tab=attendance`);
    const lees = page.locator("tr, li").filter({ hasText: lee.uniqname, visible: true });
    await expect(lees).toBeVisible();
    // Only Here and Left, which never touch attendance.
    await expect(lees.getByRole("button")).toHaveText(["Here", "Left"]);
    await expect(page.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
    await expect(page.getByText(/Activity log/)).toHaveCount(0);
    await expect(page.getByText("Wasn't in the room")).toHaveCount(0);
    await page.goto(`/officer/events/${ev.id}?tab=details`);
    await expect(page.getByRole("button", { name: "Cancel event" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Archive event" })).toBeVisible();
    await expect(deleteButton).toHaveCount(0);

    // The owner has both.
    await signIn(ownerPage, SEEDED.owner, `/officer/events/${ev.id}?tab=attendance`);
    await expect(ownerPage.getByRole("button", { name: "Remove Lee Lane" })).toBeVisible();
    await expect(ownerPage.getByText("Activity log (1)")).toBeVisible();
  } finally {
    await ownerPage.context().close();
  }

  // A raffle win but no attendance left: still no Delete.
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  const { data: wheelId, error } = await officer.rpc("create_raffle_wheel", { p_event_id: ev.id, p_name: "Robux" });
  expect(error).toBeNull();
  expect((await officer.rpc("draw_raffle_winner", { p_wheel_id: wheelId })).error).toBeNull();
  expect((await remove(lee.id)).error).toBeNull();
  expect(await attendanceCount(ev.id)).toBe(0);
  await page.reload();
  await expect(page.getByText("This event can't be deleted, because it has attendance or raffle wins.")).toBeVisible();
  await expect(deleteButton).toHaveCount(0);

  // Neither: Delete is offered.
  const empty = await createEvent({});
  await page.goto(`/officer/events/${empty.id}?tab=details`);
  await expect(deleteButton).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel event" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Archive event" })).toBeVisible();
});
