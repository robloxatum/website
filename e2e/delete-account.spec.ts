// "Delete account" on the officers' member page: the owner only. A confirm
// step, then sign-in is off and the optional data is gone, while the member's
// name, attendance and raffle wins stay. (Table by table:
// supabase/tests/security_test.sql.)
import { admin, attendanceCount, checkInAs, clientAs, createEvent, createUser, rsvpAs, SEEDED } from "./support/db";
import { expect, expectAccessible, signIn, test } from "./support/fixtures";

test("the owner deletes a member's account: signed out for good, attendance stays", async ({ page, browser }) => {
  const event = await createEvent({ open: true });
  const member = await createUser({ fullName: "Dora Delete", nickname: "Dory" });
  expect(await checkInAs(member, event.code)).toBe("ok");
  await rsvpAs(member, event.id);
  const { data: wheel } = await admin.from("raffle_wheels").insert({ event_id: event.id, name: "Prize" }).select("id").single();
  expect((await admin.from("raffle_draws").insert({ wheel_id: wheel!.id, winner_user_id: member.id })).error).toBeNull();

  // The member's own device, signed in: no delete button on the profile page.
  const other = await browser.newContext();
  const phone = await other.newPage();
  await signIn(phone, member, "/profile");
  await expect(phone.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(phone.getByRole("button", { name: /Delete/ })).toHaveCount(0);

  await signIn(page, SEEDED.owner, "/officer/members");
  await page.getByLabel("Search").fill(member.uniqname);
  const open = page.getByRole("button", { name: /^Manage Dora Delete/ });
  const openDelete = async () => {
    await open.click();
    await page.getByRole("dialog", { name: "Manage Dora Delete" }).getByRole("button", { name: "Delete account" }).click();
  };
  const dialog = page.getByRole("dialog", { name: "Delete Dora Delete's account?" });

  // Cancel and Esc change nothing, and focus goes back to the button.
  await openDelete();
  await expect(dialog).toContainText(`${member.uniqname}@umich.edu`);
  await expect(dialog).toContainText("their nickname, Roblox username, RSVPs");
  await expect(dialog).toContainText("name, uniqname, email and event attendance stay in the club's records for university verification");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expectAccessible(page, "delete account dialog");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  await openDelete();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect((await admin.from("profiles").select("deactivated_at").eq("id", member.id).single()).data?.deactivated_at).toBeNull();

  await openDelete();
  await dialog.getByRole("button", { name: "Yes, delete it" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Dora Delete's account is deleted.")).toBeFocused();
  await expect(page.getByText("Account deleted", { exact: true }).filter({ visible: true })).toHaveCount(1);
  await expect(open).toHaveCount(0);

  // Name, attendance and the raffle win stay; the rest is gone.
  const { data: kept } = await admin.from("profiles").select("full_name, uniqname, nickname, deactivated_at").eq("id", member.id).single();
  expect(kept).toMatchObject({ full_name: "Dora Delete", uniqname: member.uniqname, nickname: null, deactivated_at: expect.any(String) });
  expect(await attendanceCount(event.id)).toBe(1);
  const { data: wins } = await admin.from("raffle_draws").select("status").eq("winner_user_id", member.id);
  expect(wins).toEqual([{ status: "won" }]);
  const { count: rsvps } = await admin.from("event_rsvps").select("*", { count: "exact", head: true }).eq("user_id", member.id);
  expect(rsvps).toBe(0);
  await page.goto(`/officer/events/${event.id}?tab=attendance`);
  await expect(page.getByText("Dora Delete").filter({ visible: true }).first()).toBeVisible();
  const csv = await (await page.request.get(`/officer/events/${event.id}/attendance.csv`)).text();
  expect(csv).toContain("Dora Delete");

  // The member's device lands on sign-in instead of looping; Supabase Auth
  // itself refuses a new sign-in, and /login says why.
  await phone.goto("/profile");
  await expect(phone).toHaveURL(/\/login/);
  await expect(phone.getByRole("heading", { level: 1 })).toBeVisible();
  const again = await phone.request.get(`/auth/test-sign-in?email=${encodeURIComponent(member.email)}`);
  expect(again.status()).toBe(401);
  expect(await again.text()).toMatch(/banned/i);
  await phone.goto("/auth/callback?error=access_denied&error_code=user_banned&error_description=User+is+banned");
  await expect(phone.getByText("This account was deleted")).toBeVisible();
  await other.close();
});

test("only the owner: officers don't see it, and the database refuses everyone else", async ({ page }) => {
  const member = await createUser({ fullName: "Stan Stays" });
  const officer = await createUser({ fullName: "Olive Officer", officer: true });

  await signIn(page, officer, "/officer/members");
  await page.getByLabel("Search").fill(member.uniqname);
  await expect(page.getByText("Stan Stays").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^Manage/ })).toHaveCount(0);

  for (const who of [officer, member]) {
    const { error } = await (await clientAs(who)).rpc("owner_delete_account", { p_user_id: member.id });
    expect(error?.code).toBe("42501");
  }

  // The owner has no such button on themselves.
  await signIn(page, SEEDED.owner, "/officer/members");
  await page.getByLabel("Search").fill(SEEDED.owner);
  await expect(page.getByText(SEEDED.owner).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^Manage/ })).toHaveCount(0);
});
