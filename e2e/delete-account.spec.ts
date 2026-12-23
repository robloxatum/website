// "Delete my account" on the profile page: a confirm step, then the member and
// everything about them is gone. (What's deleted, table by table:
// supabase/tests/security_test.sql.)
import { admin, attendanceCount, checkInAs, createEvent, createUser, profile, rsvpAs, SEEDED } from "./support/db";
import { expect, expectAccessible, signIn, test } from "./support/fixtures";

test("a member deletes their account: confirm, gone, signed out, on every device", async ({ page, browser }) => {
  const event = await createEvent({ open: true });
  const member = await createUser({ fullName: "Dora Delete" });
  expect(await checkInAs(member, event.code)).toBe("ok");
  await rsvpAs(member, event.id);
  expect(await attendanceCount(event.id)).toBe(1);

  // A second device, signed in.
  const other = await browser.newContext();
  const phone = await other.newPage();
  await signIn(phone, member, "/profile");
  await expect(phone.getByRole("heading", { name: "Delete my account" })).toBeVisible();

  await signIn(page, member, "/profile");
  const open = page.getByRole("button", { name: "Delete my account" });
  const dialog = page.getByRole("dialog", { name: "Delete your account?" });

  // Cancel and Esc change nothing, and focus goes back to the button.
  await open.click();
  await expect(dialog).toContainText("This can't be undone.");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expectAccessible(page, "delete account dialog");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  await open.click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await profile(member.id)).toBeTruthy();

  await open.click();
  await dialog.getByRole("button", { name: "Yes, delete it" }).click();
  await expect(page).toHaveURL(/\/login\?deleted=1$/);
  await expect(page.getByText("Your account is deleted")).toBeVisible();

  const { data: user } = await admin.auth.admin.getUserById(member.id);
  expect(user.user).toBeNull();
  const { data: rows } = await admin.from("profiles").select("id").eq("id", member.id);
  expect(rows).toEqual([]);
  expect(await attendanceCount(event.id)).toBe(0);

  // Signed out here; the other device lands on sign-in instead of looping.
  await page.goto("/profile");
  await expect(page).toHaveURL(/\/login/);
  await phone.goto("/profile");
  await expect(phone).toHaveURL(/\/login/);
  await expect(phone.getByRole("heading", { level: 1 })).toBeVisible();
  await other.close();
});

test("the owner sees why instead of a button", async ({ page }) => {
  await signIn(page, SEEDED.owner, "/profile");
  await expect(page.getByText(/You.re the club.s owner on this site/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete my account" })).toHaveCount(0);
});
