// Manual attendance: only the owner marks a member as attended (and undoes it).
import { admin, attendanceCount, checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname } from "./support/db";
import { expect, signIn, test } from "./support/fixtures";

const row = (page: import("@playwright/test").Page, uniqname: string) => page.locator("tr, li").filter({ hasText: uniqname, visible: true });

test("the owner adds someone after the event ended, sees the tag and the CSV column, then removes it", async ({ page }) => {
  const jane = await createUser({ fullName: "Jane Doe" });
  const ev = await createEvent({ startMin: -180, endMin: -60 }); // ended; check-in closed
  const owner = await userByUniqname(SEEDED.owner);
  await signIn(page, SEEDED.owner, `/officer/events/${ev.id}?tab=attendance`);

  await page.getByRole("button", { name: "Add attendee" }).click();
  await page.getByLabel("Search members").fill(jane.uniqname);
  await page.getByRole("button", { name: `Pick Jane Doe (${jane.uniqname})` }).click();
  await expect(page.getByText(`Mark Jane D. as attended ${ev.title}?`)).toBeVisible();
  await page.getByRole("button", { name: "Mark attended" }).click();
  await expect(page.getByText("Marked Jane D. as attended.")).toBeVisible();

  await expect(row(page, jane.uniqname).getByText("Added manually")).toBeVisible();
  const { data } = await admin.from("attendance").select("is_manual, added_by").eq("event_id", ev.id).eq("user_id", jane.id).single();
  expect(data).toEqual({ is_manual: true, added_by: owner.id });

  // Searching again: already in, so no Pick button.
  await page.getByRole("button", { name: "Add attendee" }).click();
  await page.getByLabel("Search members").fill(jane.uniqname);
  await expect(page.getByText("Already attended")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Pick / })).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel" }).click();

  const rows = (await (await page.request.get(`/officer/events/${ev.id}/attendance.csv`)).text()).replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  const cells = (r: string) => [...r.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1]);
  expect(cells(rows[0]).slice(-4)).toEqual(["Checked in", "Checked in at (Ann Arbor time)", "Manual", "RSVP"]);
  expect(cells(rows.find((r) => r.includes(jane.uniqname)) ?? "").slice(-4)).toEqual(["Yes", expect.any(String), "Yes", "No"]);

  page.on("dialog", (d) => d.accept());
  await row(page, jane.uniqname).getByRole("button", { name: "Remove" }).click();
  await expect(row(page, jane.uniqname)).toHaveCount(0);
  expect(await attendanceCount(ev.id)).toBe(0);
});

test("officers don't see Add attendee or Remove on manual entries, and the database refuses them", async ({ page }) => {
  const added = await createUser({ fullName: "Hand Added" });
  const real = await createUser({ fullName: "Real Checkin" });
  const ev = await createEvent({ open: true });
  expect(await checkInAs(real, ev.code)).toBe("ok");
  const ownerClient = await clientAs(await userByUniqname(SEEDED.owner));
  expect((await ownerClient.rpc("owner_add_attendance", { p_event_id: ev.id, p_user_id: added.id })).data).toBe("added");

  await signIn(page, SEEDED.officer, `/officer/events/${ev.id}?tab=attendance`);
  await expect(page.getByRole("heading", { name: "Attendance" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add attendee" })).toHaveCount(0);
  await expect(row(page, added.uniqname).getByText("Added manually")).toBeVisible();
  await expect(row(page, added.uniqname).getByRole("button", { name: "Remove" })).toHaveCount(0);
  await expect(row(page, real.uniqname).getByText("Added manually")).toHaveCount(0);
  // Real check-ins too: only the owner removes them (attendance-protection.spec.ts).
  await expect(row(page, real.uniqname).getByRole("button", { name: "Remove" })).toHaveCount(0);

  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  const add = await officer.rpc("owner_add_attendance", { p_event_id: ev.id, p_user_id: real.id });
  expect(add.error?.code).toBe("42501");
  const remove = await officer.rpc("owner_remove_attendance", { p_event_id: ev.id, p_user_id: added.id });
  expect(remove.error?.code).toBe("42501");
  const direct = await officer.from("attendance").delete().eq("event_id", ev.id);
  expect(direct.error?.code).toBe("42501");
  expect(await attendanceCount(ev.id)).toBe(2);
});
