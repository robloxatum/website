// 36. The fixes from the December bug hunt: screens that stay truthful on a bad
//     connection, two officers at once, and pages that hold long text.
import type { Page } from "@playwright/test";
import { admin, checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname } from "./support/db";
import { expect, expectAccessible, signIn, test } from "./support/fixtures";

const DB = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/**`;
const blockDatabase = (page: Page) => page.route(DB, (route) => route.abort());

/** Failed requests are the point of these tests: only uncaught errors count. */
const ignoreFailedRequests = (errors: string[]) => {
  const other = errors.filter((e) => !/Failed to load resource|WebSocket|ERR_|Live refresh failed/.test(e));
  errors.splice(0, errors.length, ...other);
};
const officerRpc = async (fn: string, args: Record<string, unknown>) => {
  const { data, error } = await (await clientAs(await userByUniqname(SEEDED.officer))).rpc(fn, args);
  expect(error, fn).toBeNull();
  return data;
};

test("officer panels keep working when the browser can't reach the database, and say so when nothing can", async ({ page, pageErrors }) => {
  test.slow();
  const event = await createEvent({ open: true });
  expect(await checkInAs(await createUser({ fullName: "Ada Lovelace" }), event.code)).toBe("ok");
  await blockDatabase(page);
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=teams`);
  const teams = page.getByRole("region", { name: "Teams" });
  await teams.getByRole("button", { name: "Roll call" }).click();
  await expect(teams.getByTestId("roll-call-count")).toContainText("0 answered, 1 to go");
  await teams.getByRole("button", { name: "End roll call" }).click();
  await expect(teams.getByTestId("roll-call-result")).toBeVisible();
  await teams.getByRole("button", { name: "Set up teams" }).click();
  await teams.getByRole("button", { name: "Lock teams" }).click();
  await expect(teams.getByRole("button", { name: "Unlock teams" })).toBeVisible();

  await page.goto(`/officer/events/${event.id}?tab=polls`);
  const form = page.getByRole("form", { name: "Create poll" });
  await form.getByLabel("Poll question").fill("Pizza?");
  await form.getByLabel("Option 1", { exact: true }).fill("Yes");
  await form.getByLabel("Option 2", { exact: true }).fill("No");
  await form.getByRole("button", { name: "Create poll" }).click();
  await expect(page.getByRole("article", { name: "Pizza?" })).toBeVisible();
  const notice = page.getByText("Live updates aren't working. Reload to see changes.");
  await expect(notice).toBeHidden();

  // Our own server doesn't answer either.
  await page.route("**/live?panel=*", (route) => route.abort());
  await expect(notice).toBeVisible({ timeout: 25_000 });
  await expect(page.getByRole("article", { name: "Pizza?" })).toBeVisible();
  await expectAccessible(page, "stale notice");
  await page.unroute("**/live?panel=*");
  await expect(notice).toBeHidden({ timeout: 25_000 });
  ignoreFailedRequests(pageErrors);
});

test("the live panel data is for officers only", async ({ page }) => {
  const event = await createEvent({ open: true });
  await signIn(page, SEEDED.member, "/");
  expect((await page.request.get(`/officer/events/${event.id}/live?panel=teams`)).status()).toBe(403);
  await signIn(page, SEEDED.officer, "/");
  const ok = await page.request.get(`/officer/events/${event.id}/live?panel=checkin`);
  expect(ok.headers()["cache-control"]).toContain("no-store");
  expect((await ok.json()).flags.checkin_open).toBe(true);
  expect((await page.request.get(`/officer/events/${event.id}/live?panel=toString`)).status()).toBe(404);
});
