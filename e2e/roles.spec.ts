// 7. Roles: the owner changes roles; officers can't; nobody can demote the last owner.
import { admin, clientAs, createUser, profile, SEEDED, userByUniqname } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, signIn, test } from "./support/fixtures";

const memberRow = (page: import("@playwright/test").Page, uniqname: string) =>
  // A table row on wide screens, a card (list item) on phones.
  page.locator("tr:visible, li:visible").filter({ hasText: uniqname });

/** The row's Manage button; its dialog has Change role and Delete account. */
const manage = (row: import("@playwright/test").Locator) => row.getByRole("button", { name: /^Manage/ });
const pick = (page: import("@playwright/test").Page, what: string) => page.getByRole("dialog", { name: /^Manage/ }).getByRole("button", { name: what }).click();

test("the owner gives each role and takes it back; each change is logged", async ({ page, browser }) => {
  const m = await createUser({ fullName: "Rosa Rolechange" });
  await signIn(page, SEEDED.owner, "/officer/members");
  await page.getByLabel("Search").fill(m.uniqname);
  const row = memberRow(page, m.uniqname);
  const dialog = page.getByRole("dialog", { name: "Change Rosa Rolechange's role" });

  // Opens on the current role, by keyboard; Escape changes nothing and gives focus back.
  await manage(row).focus();
  await page.keyboard.press("Enter");
  await expectAccessible(page, "manage a member");
  await pick(page, "Change role");
  await expect(dialog.getByRole("radio", { name: "Member (now)" })).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Pick a new role" })).toBeDisabled();
  await expectAccessible(page, "change role");
  await page.keyboard.press("ArrowDown");
  await expect(dialog.getByRole("radio", { name: "Committee" })).toBeChecked();
  await expect(dialog.getByRole("radio", { name: "Committee" })).toHaveAccessibleDescription(/Can't win raffles unless a wheel includes them\./);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(manage(row)).toBeFocused();
  expect(await profile(m.id)).toMatchObject({ is_officer: false, club_title: null });

  const give = async (role: string, saved: Record<string, unknown>) => {
    await manage(row).click();
    await pick(page, "Change role");
    await dialog.getByRole("radio", { name: role }).check();
    await dialog.getByRole("button", { name: `Make ${role}` }).click();
    await expect(dialog).toHaveCount(0);
    expect(await profile(m.id)).toMatchObject(saved);
  };
  await give("Committee", { is_officer: false, club_title: "committee" });
  await expect(row.getByText("Committee", { exact: true })).toBeVisible();
  await give("Director", { is_officer: true, club_title: "director" });
  await expect(row.getByText("Director", { exact: true })).toBeVisible();
  await expect(row.getByText("Officer", { exact: true })).toHaveCount(0);
  await expectLayoutOk(page, "members with titles");

  // The director: officer pages, the badge on their own profile, no owner controls.
  const context = await browser.newContext({ viewport: page.viewportSize()! });
  const director = await context.newPage();
  await signIn(director, m, "/profile");
  await expect(director.getByText("Director", { exact: true })).toBeVisible();
  await expectAccessible(director, "profile with a title");
  await director.goto("/officer/members");
  await expect(director.getByLabel("Search")).toBeVisible();
  await expect(manage(director.locator("main"))).toHaveCount(0);
  await expect(director.getByRole("button", { name: /^Manage/ })).toHaveCount(0);
  await expect(director.getByText(/Activity log/)).toHaveCount(0);
  const csv = await (await director.request.get("/officer/members.csv")).text();
  expect(csv.split("\n")[0]).toContain(`"Officer","Title","Events attended"`);
  expect(csv.split("\n").find((l) => l.includes(m.uniqname))).toContain(`"yes","Director",`);

  await give("Officer", { is_officer: true, club_title: null });
  await expect(row.getByText("Officer", { exact: true })).toBeVisible();
  await give("Member", { is_officer: false, club_title: null });
  await director.goto("/officer/members");
  await expect(director.getByRole("heading", { name: /officers only/i })).toBeVisible();
  await director.goto("/profile");
  await expect(director.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(director.getByText("Your club title:")).toHaveCount(0);
  await context.close();

  await page.goto("/officer/activity?type=roles");
  const mine = page.getByRole("list", { name: "Activity" }).getByRole("listitem").filter({ hasText: m.uniqname });
  await expect(mine).toContainText(["Officer → Member", "Director → Officer", "Committee → Director", "Member → Committee"]);
});

test("a committee member has a badge on their profile and no officer access", async ({ page }) => {
  const m = await createUser({ fullName: "Cam Committee" });
  await admin.from("profiles").update({ club_title: "committee" }).eq("id", m.id);
  await signIn(page, m, "/profile");
  await expect(page.getByText("Committee", { exact: true })).toBeVisible();
  await expectLayoutOk(page, "profile with a title");
  expect((await page.request.get("/officer/members.csv")).status()).toBe(403);
  // A title never puts anyone on the public site.
  await page.goto("/about");
  await expect(page.getByRole("heading", { name: "Founders" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Team", exact: true })).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("Cam");
});

test("officers can't change roles (no buttons, and the database refuses)", async ({ page }) => {
  const m = await createUser();
  await signIn(page, SEEDED.officer, "/officer/members");
  await expect(page.getByLabel("Search")).toBeVisible();
  await expect(manage(page.locator("main"))).toHaveCount(0);

  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  expect((await officer.rpc("set_officer", { p_user_id: m.id, p_is_officer: true })).error).not.toBeNull();
  expect((await officer.rpc("set_member_role", { p_user_id: m.id, p_role: "director" })).error).not.toBeNull();
  // Nor by writing the columns directly.
  await officer.from("profiles").update({ is_officer: true, is_owner: true }).eq("id", m.id);
  await officer.from("profiles").update({ club_title: "committee" }).eq("id", m.id);
  expect(await profile(m.id)).toMatchObject({ is_officer: false, is_owner: false, club_title: null });
});

test("nobody can demote the last owner, not even the owner", async ({ page }) => {
  const ownerUser = await userByUniqname(SEEDED.owner);
  await signIn(page, SEEDED.owner, "/officer/members");
  await page.getByLabel("Search").fill(SEEDED.owner);
  await expect(memberRow(page, SEEDED.owner).getByText("Owner", { exact: true })).toBeVisible();
  await expect(memberRow(page, SEEDED.owner).getByRole("button", { name: /^Manage/ })).toHaveCount(0);

  const owner = await clientAs(ownerUser);
  const viaRpc = await owner.rpc("set_officer", { p_user_id: ownerUser.id, p_is_officer: false });
  expect(viaRpc.error).not.toBeNull();
  await owner.from("profiles").update({ is_owner: false, is_officer: false }).eq("id", ownerUser.id);
  // Even with full database rights (the trigger guards it).
  const viaAdmin = await admin.from("profiles").update({ is_owner: false }).eq("id", ownerUser.id);
  expect(viaAdmin.error?.message ?? "").toMatch(/owner/i);
  expect(await profile(ownerUser.id)).toMatchObject({ is_owner: true, is_officer: true });
});
