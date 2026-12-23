// "Delete my account" on the profile page: a confirm step, then sign-in is off
// and the optional data is gone, while their name and attendance stay. (What's deleted, table by table:
// supabase/tests/security_test.sql.)
import { admin, attendanceCount, checkInAs, createEvent, createUser, rsvpAs, SEEDED } from "./support/db";
import { expect, expectAccessible, signIn, test } from "./support/fixtures";

test("a member deletes their account: signed out everywhere for good, attendance stays", async ({ page, browser }) => {
  const event = await createEvent({ open: true });
  const member = await createUser({ fullName: "Dora Delete", nickname: "Dory" });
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
  await expect(dialog).toContainText("your name, uniqname, email and event attendance stay in the club's records");
  await expect(dialog).toContainText("your nickname, Roblox username, RSVPs");
  await expect(dialog).toContainText("This can't be undone.");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expectAccessible(page, "delete account dialog");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  await open.click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect((await admin.from("profiles").select("deactivated_at").eq("id", member.id).single()).data?.deactivated_at).toBeNull();

  await open.click();
  await dialog.getByRole("button", { name: "Yes, delete it" }).click();
  await expect(page).toHaveURL(/\/login\?deleted=1$/);
  await expect(page.getByText("Your account is deleted")).toBeVisible();

  // Name and attendance stay; the rest is gone.
  const { data: kept } = await admin.from("profiles").select("full_name, uniqname, nickname, deactivated_at").eq("id", member.id).single();
  expect(kept).toMatchObject({ full_name: "Dora Delete", uniqname: member.uniqname, nickname: null, deactivated_at: expect.any(String) });
  expect(await attendanceCount(event.id)).toBe(1);
  const { count: rsvps } = await admin.from("event_rsvps").select("*", { count: "exact", head: true }).eq("user_id", member.id);
  expect(rsvps).toBe(0);

  // Signed out here; the other device lands on sign-in instead of looping.
  await page.goto("/profile");
  await expect(page).toHaveURL(/\/login/);
  await phone.goto("/profile");
  await expect(phone).toHaveURL(/\/login/);
  await expect(phone.getByRole("heading", { level: 1 })).toBeVisible();
  await other.close();

  // Supabase Auth itself refuses a new sign-in, and /login says why.
  const again = await page.request.get(`/auth/test-sign-in?email=${encodeURIComponent(member.email)}`);
  expect(again.status()).toBe(401);
  expect(await again.text()).toMatch(/banned/i);
  await page.goto("/auth/callback?error=access_denied&error_code=user_banned&error_description=User+is+banned");
  await expect(page.getByText("This account was deleted")).toBeVisible();

  // Officers still see them, in the event's attendance and the member list.
  await signIn(page, SEEDED.owner, `/officer/events/${event.id}`);
  await expect(page.getByText("Dora Delete").filter({ visible: true }).first()).toBeVisible();
  const csv = await (await page.request.get(`/officer/events/${event.id}/attendance.csv`)).text();
  expect(csv).toContain("Dora Delete");
  await page.goto("/officer/members");
  await page.getByLabel("Search").fill(member.uniqname);
  await expect(page.getByText("Account deleted").filter({ visible: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Make officer" })).toHaveCount(0);
});

test("the owner sees why instead of a button", async ({ page }) => {
  await signIn(page, SEEDED.owner, "/profile");
  await expect(page.getByText(/You.re the club.s owner on this site/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete my account" })).toHaveCount(0);
});
