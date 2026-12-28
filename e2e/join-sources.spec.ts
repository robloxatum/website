// Where sign-ups come from: the label on the link someone opened is counted when
// they finish signing up, and officers see counts, never a label with fewer than 3.
import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { clientAs, createEvent, createUser, profile, SEEDED, type TestUser } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, signIn, test } from "./support/fixtures";

type Counts = { sources: { label: string; joined: number }[]; other: number };
async function counts(): Promise<Counts> {
  const officer = await clientAs({ email: `${SEEDED.officer}@umich.edu` } as TestUser);
  const { data, error } = await officer.rpc("join_source_counts", { p_from: null, p_to: null });
  expect(error).toBeNull();
  return data;
}
const unknown = (c: Counts) => c.sources.find((s) => s.label === "unknown")?.joined ?? 0;

/** Someone new opens this link, signs in and finishes signing up, in one tab. */
async function signUpFrom(page: Page, link: string) {
  await page.context().clearCookies();
  await page.goto(link);
  await page.waitForLoadState("networkidle");
  const user = await createUser({ onboarded: false });
  await signIn(page, user, "/events");
  await expect(page).toHaveURL(/\/welcome/);
  await page.getByRole("button", { name: "Let's go" }).click();
  await expect(page).toHaveURL(/\/events$/);
  expect((await profile(user.id)).onboarded_at).not.toBeNull();
  return user;
}

test("the label someone arrived with is counted once they've signed up, and named from 3 on", async ({ page }) => {
  const label = `e2e-${randomUUID().slice(0, 8)}`;
  const event = await createEvent({ startMin: 60 * 24 * 5, endMin: 60 * 24 * 5 + 60 });
  const before = await counts();

  // From the Join page, tidied as the QR code page does; then from an event's page.
  await signUpFrom(page, `/join?src=${label.toUpperCase()}!`);
  await signUpFrom(page, `/events/${event.id}?src=${label}`);
  const two = await counts();
  expect(JSON.stringify(two), "a label with 2 isn't named").not.toContain(label);
  expect(two.other).toBe(before.other + 2);

  // From any other page, looking around first. The third: now it's named.
  await page.goto(`/?src=${label}`);
  const third = await signUpFrom(page, "/about");
  const three = await counts();
  expect(three.sources).toContainEqual({ label, joined: 3 });
  expect(three.other).toBe(before.other);

  // Saving the profile later, or asking again, counts nothing.
  const again = await clientAs(third);
  expect((await again.rpc("finish_sign_up", { p_label: label })).error).toBeNull();
  expect((await again.from("profiles").update({ onboarded_at: null }).eq("id", third.id)).error).toBeNull();
  expect((await again.rpc("finish_sign_up", { p_label: label })).error).toBeNull();
  expect((await profile(third.id)).onboarded_at).not.toBeNull();
  expect((await again.rpc("join_source_counts", { p_from: null, p_to: null })).error?.message).toBe("Officers only");
  expect(await counts()).toEqual(three);
});

test("a new tab without a label counts as unknown", async ({ page }) => {
  const before = await counts();
  await signUpFrom(page, "/join");
  const after = await counts();
  // Below 3 "unknown" is in "other" too.
  expect(unknown(after) + after.other).toBe(unknown(before) + before.other + 1);
});

test("officers' Analytics: labels, unknown and other, on every width", async ({ page }) => {
  const id = randomUUID().slice(0, 6);
  const long = `poster-with-a-very-long-label-for-the-diag-${id}`.slice(0, 48);
  const small = `one-only-${id}`;
  for (const [label, n] of [[`festifall-${id}`, 6], [long, 4], [`instagram-${id}`, 3], [small, 1]] as const) {
    for (let i = 0; i < n; i++) {
      const { error } = await (await clientAs(await createUser({ onboarded: false }))).rpc("finish_sign_up", { p_label: label });
      expect(error).toBeNull();
    }
  }
  await signIn(page, SEEDED.officer, "/officer/analytics");
  const list = page.getByRole("list", { name: "Sign-ups by label" });
  await expect(list.getByRole("listitem").filter({ hasText: `festifall-${id}` })).toHaveText(/6 sign-ups$/);
  await expect(list.getByRole("listitem").filter({ hasText: long })).toHaveText(/4 sign-ups$/);
  await expect(list.getByRole("listitem").filter({ hasText: "Unknown (no label)" })).toHaveCount(1);
  await expect(list.getByRole("listitem").last()).toContainText("Other (fewer than 3 each)");
  // Not on the page, and not in anything sent with it.
  expect(await page.content()).not.toContain(small);
  await expectLayoutOk(page, "analytics with labels");
  await expectAccessible(page, "analytics with labels");
  if (process.env.SHOTS) {
    mkdirSync("design/exports/join-sources", { recursive: true });
    const shot = (name: string) => page.screenshot({ path: `design/exports/join-sources/${name}-${test.info().project.name}.png` });
    await list.evaluate((el) => el.closest("section")!.scrollIntoView({ block: "center" }));
    await shot("analytics");
    await page.goto("/officer/flyer");
    await page.getByLabel(/^Label/).fill("festifall-2027");
    await page.locator("#flyer-label-help").evaluate((el) => el.scrollIntoView({ block: "center" }));
    await shot("flyer-label");
    await page.goto("/privacy");
    await page.getByText("How many new members each flyer").evaluate((el) => el.scrollIntoView({ block: "center" }));
    await shot("privacy");
  }
});
