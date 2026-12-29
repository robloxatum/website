// "Get involved": officers write the list and open the form, members answer,
// change and withdraw, officers read, and the owner's log says who opened it.
import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { admin, clientAs, createUser, SEEDED, userByUniqname } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, isPhone, signIn, test } from "./support/fixtures";

const clean = async () => {
  await admin.from("involved_answers").delete().not("user_id", "is", null);
  await admin.from("involved_roles").delete().not("id", "is", null);
  await admin.from("involved_form").update({ is_open: false }).eq("id", true);
};
test.beforeEach(clean);
test.afterAll(clean);

async function shot(page: Page, name: string, fullPage = true) {
  if (!process.env.SHOTS) return;
  const dir = "design/exports/get-involved";
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isPhone(page) ? "phone" : "desktop"}.png`, fullPage });
}
/**
 * A public page that was already being rebuilt when an officer saved can show
 * the version from before for about 5 seconds (src/lib/refresh-cache.ts), so a
 * visitor reloads. One that stays wrong still fails.
 */
const reloadUntilVisible = (page: Page, what: Locator) =>
  expect(async () => {
    if (!(await what.isVisible())) await page.reload();
    await expect(what).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
const look = async (page: Page, name: string) => {
  await expectLayoutOk(page, name);
  await expectAccessible(page, name);
  await shot(page, name);
};

test("officers write the list and open it; a member answers, changes it and withdraws", async ({ page, browser }) => {
  test.slow();
  const context = await browser.newContext({ viewport: page.viewportSize()! });
  const officer = await context.newPage();
  const member = await createUser({ fullName: "Ivy Volved", nickname: "Ive" });

  // Closed to start with, and it can't open with nothing on the list.
  await page.goto("/get-involved");
  await expect(page.getByText("We're not taking answers right now.")).toBeVisible();
  await signIn(officer, SEEDED.officer, "/officer/involved");
  await expect(officer.getByRole("heading", { name: "The form is closed" })).toBeVisible();
  await expect(officer.getByText("No answers yet.")).toBeVisible();
  await officer.getByRole("button", { name: "Open the form" }).click();
  await expect(officer.getByRole("alert").filter({ hasText: "Add a committee or role on Site content first." })).toBeVisible();

  // The list, on Site content.
  await officer.getByRole("link", { name: "Edit the list" }).click();
  const section = officer.locator("section").filter({ has: officer.getByRole("heading", { name: "Get involved", exact: true }) });
  const add = async (name: string, blurb: string) => {
    await section.getByRole("button", { name: "Add a committee or role" }).click();
    await section.getByLabel("Committee or role", { exact: true }).last().fill(name);
    await section.getByLabel(/What it does/).last().fill(blurb);
  };
  await add("E2E Events", "Plan and run game nights.");
  await add("E2E events", "");
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("alert")).toHaveText("“E2E events” is on the list twice.");
  await section.getByLabel("Committee or role", { exact: true }).last().fill("E2E Design");
  await add("E2E Social media", "Posts and short videos.");
  await section.getByRole("button", { name: "Preview" }).click();
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByText("Saved. It's live on the site now.")).toBeVisible();
  await expect(section.getByText(/Last edited by/)).toBeVisible();
  await section.getByRole("heading", { name: "Get involved", exact: true }).scrollIntoViewIfNeeded();
  await shot(officer, "officer-list", false);

  // Opened, and linked from About and Links.
  await officer.goto("/officer/involved");
  await officer.getByRole("button", { name: "Open the form" }).click();
  await expect(officer.getByRole("heading", { name: "The form is open", exact: true })).toBeVisible();
  for (const path of ["/about", "/links"]) {
    await page.goto(path);
    const link = page.getByRole("link", { name: "Help run the club" });
    await reloadUntilVisible(page, link);
    await expect(link).toHaveAttribute("href", "/get-involved");
  }

  // Signed out: the list and a way in.
  await page.goto("/get-involved");
  await reloadUntilVisible(page, page.getByText("Plan and run game nights."));
  await expect(page.getByRole("link", { name: "Sign in to answer" })).toHaveAttribute("href", "/login?next=/get-involved");
  await look(page, "signed-out");

  // A member answers.
  await signIn(page, member, "/get-involved");
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
  await page.getByRole("checkbox", { name: /E2E Events/ }).check();
  await page.getByRole("checkbox", { name: /E2E Design/ }).check();
  await page.getByLabel(/Why/).fill("I ran events in high school.\nAnd I like posters.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Got it, thanks! Officers can see your answer.")).toBeVisible();
  await look(page, "answered");

  // Changed, and still there after a reload.
  await page.getByRole("checkbox", { name: /E2E Design/ }).uncheck();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Got it, thanks! Officers can see your answer.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("checkbox", { name: /E2E Events/ })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /E2E Design/ })).not.toBeChecked();
  await expect(page.getByLabel(/Why/)).toHaveValue("I ran events in high school.\nAnd I like posters.");

  // The officer reads it, and filters.
  await officer.reload();
  const answers = officer.getByRole("list", { name: "Answers" });
  await expect(answers.getByRole("heading", { name: "Ivy Volved (Ive)" })).toBeVisible();
  await expect(answers.getByRole("list", { name: "Interested in" })).toHaveText("E2E Events");
  await expect(answers.getByRole("link", { name: `${member.uniqname}@umich.edu` })).toBeVisible();
  await look(officer, "officer-answers");
  await officer.getByRole("link", { name: "E2E Design (0)" }).click();
  await expect(officer.getByText("Nobody picked this one.")).toBeVisible();
  await officer.getByRole("link", { name: "E2E Events (1)" }).click();
  await expect(answers).toBeVisible();

  // Taken off the list: the officer still sees what was picked, members don't see it listed.
  await officer.goto("/officer/content");
  await section.getByRole("button", { name: "Remove E2E Events" }).click();
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByText("Saved. It's live on the site now.")).toBeVisible();
  await officer.goto("/officer/involved");
  await expect(answers.getByRole("list", { name: "Interested in" })).toHaveText("E2E Events (off the list)");

  // Closed: the member sees their answer and can only withdraw it.
  await officer.getByRole("button", { name: "Close the form" }).click();
  await expect(officer.getByRole("heading", { name: "The form is closed" })).toBeVisible();
  await page.goto("/profile");
  await page.getByRole("link", { name: "Your Get involved answer" }).click();
  await expect(page).toHaveURL(/\/get-involved$/);
  await reloadUntilVisible(page, page.getByRole("heading", { name: "Your answer" }));
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await look(page, "closed-with-answer");
  await page.getByRole("button", { name: "Withdraw my answer" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Withdraw", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Your answer" })).toHaveCount(0);
  expect((await admin.from("involved_answers").select("user_id")).data).toEqual([]);

  // The owner's log: who opened and closed it.
  const owner = await (await browser.newContext({ viewport: page.viewportSize()! })).newPage();
  await signIn(owner, SEEDED.owner, "/officer/activity?type=get-involved");
  const rows = owner.getByRole("list", { name: "Activity" }).getByRole("listitem");
  const name = (await userByUniqname(SEEDED.officer)).fullName;
  await expect(rows.nth(0)).toContainText("Get involved form closed");
  await expect(rows.nth(0)).toContainText(`by ${name}`);
  await expect(rows.nth(1)).toContainText("Get involved form opened");
  await shot(owner, "activity-log", false);
  await owner.context().close();
  await context.close();
});

test("a form left open while the officers close it or change the list says so, and saves nothing", async ({ page }) => {
  const { data: role } = await admin.from("involved_roles").insert({ position: 0, name: `E2E ${randomUUID().slice(0, 6)}` }).select("id").single();
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  await signIn(page, SEEDED.officer, "/officer/involved");
  await page.getByRole("button", { name: "Open the form" }).click();
  await expect(page.getByRole("heading", { name: "The form is open", exact: true })).toBeVisible();

  const member = await createUser();
  await page.context().clearCookies();
  await signIn(page, member, "/get-involved");
  await page.getByRole("checkbox").check();
  await page.getByLabel(/Why/).fill("Keep this");
  await officer.from("involved_form").update({ is_open: false }).eq("id", true);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The form just closed, so this wasn't saved." })).toBeVisible();
  await expect(page.getByLabel(/Why/)).toHaveValue("Keep this");

  await officer.from("involved_form").update({ is_open: true }).eq("id", true);
  await admin.from("involved_roles").update({ removed: true }).eq("id", role!.id);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The list just changed, so this wasn't saved." })).toBeVisible();
  expect((await admin.from("involved_answers").select("user_id")).data).toEqual([]);
});

test("Edit the list opens Site content at Get involved, and the menu says Site content", async ({ page }) => {
  await signIn(page, SEEDED.officer, "/officer/involved");
  await page.getByRole("link", { name: "Edit the list" }).click();
  await expect(page).toHaveURL(/\/officer\/content#involved-title$/);
  const heading = page.getByRole("heading", { name: "Get involved", exact: true });
  const atTop = async () => {
    await expect(heading).toBeInViewport();
    const header = (await page.locator("header").first().boundingBox())!;
    await expect.poll(async () => (await heading.boundingBox())!.y, "clear of the site's top bar").toBeGreaterThanOrEqual(header.y + header.height);
  };
  await atTop();
  const menu = page.getByRole("navigation", { name: "Officer" });
  if (isPhone(page)) await menu.getByRole("button", { name: "More" }).click();
  // At once: "Get involved" doesn't stay lit while it fades.
  const lit = () => menu.locator("a").evaluateAll((links) => links.filter((a) => getComputedStyle(a).backgroundColor !== "rgba(0, 0, 0, 0)").map((a) => a.textContent));
  expect(await lit()).toEqual(["Site content"]);
  await expect(menu.locator('[aria-current="page"]')).toHaveText(["Site content"]);
  await page.reload();
  await atTop();
});

test("members can't open the officers' page", async ({ page }) => {
  await signIn(page, SEEDED.member, "/officer/involved");
  await expect(page.getByRole("heading", { name: /Officers only/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /the form/ })).toHaveCount(0);
});
