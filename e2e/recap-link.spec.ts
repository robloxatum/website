// The recap link: an officer pastes the club's Instagram or TikTok post on the
// event's Details; once the event is over, its page shows "See the recap".
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import { admin, createEvent, SEEDED, updateEvent } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, isPhone, signIn, test } from "./support/fixtures";

const POST = "https://www.instagram.com/p/Abc_1-2/";

async function shot(page: Page, name: string) {
  if (!process.env.SHOTS) return;
  const dir = "design/exports/recap-link";
  mkdirSync(dir, { recursive: true });
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${dir}/${name}-${isPhone(page) ? "phone" : "desktop"}.png` });
}
const recapOf = async (id: string) => (await admin.from("events").select("recap_url").eq("id", id).single()).data!.recap_url as string | null;
const recapLink = (page: Page) => page.getByRole("main").getByRole("link", { name: "See the recap" });

test("an officer adds the recap link; visitors see it once the event is over; the owner's log has it", async ({ page, browser }) => {
  const title = `Recap night ${Date.now()}`;
  const ev = await createEvent({ title, startMin: -300, endMin: -180 });
  await signIn(page, SEEDED.officer, `/officer/events/${ev.id}?tab=details`);
  const input = page.getByLabel(/Recap post link/);
  const save = async (value: string) => {
    await input.fill(value);
    await page.getByRole("button", { name: "Save changes" }).click();
  };

  // Anything else is refused, and stays typed.
  await save("https://youtube.com/watch?v=x");
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("The recap link has to be an Instagram or TikTok post.");
  await expect(input).toHaveValue("https://youtube.com/watch?v=x");
  expect(await recapOf(ev.id)).toBeNull();

  // Saved without what the share button added.
  await save(`${POST}?igsh=MWx5`);
  await expect(page.getByText("Saved!")).toBeVisible();
  expect(await recapOf(ev.id)).toBe(POST);
  await page.goto(`/officer/events/${ev.id}?tab=details`);
  await expect(input).toBeVisible(); // it arrives hidden first, and already has its value then
  await expect(input).toHaveValue(POST);
  await expectLayoutOk(page, "event details with a recap link");
  await expectAccessible(page, "event details with a recap link");
  await input.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await shot(page, "officer-field");
  const events = execFileSync("sh", ["-c", "cat > \"$0\" && unzip -p \"$0\" events.csv", test.info().outputPath("backup.zip")], {
    input: await (await page.request.get("/officer/backup.zip")).body(),
    encoding: "utf8",
  });
  expect(events).toContain(POST);

  // Anyone, signed out: a new tab, and the other site isn't told where from.
  const visitor = await (await browser.newContext({ viewport: page.viewportSize()! })).newPage();
  await visitor.goto(`/events/${ev.id}`);
  await expect(recapLink(visitor)).toHaveAttribute("href", POST);
  await expect(recapLink(visitor)).toHaveAttribute("target", "_blank");
  await expect(recapLink(visitor)).toHaveAttribute("rel", "noopener noreferrer");
  await expect(recapLink(visitor)).toHaveAccessibleName(/on Instagram, opens in a new tab/);
  expect((await recapLink(visitor).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expectLayoutOk(visitor, "past event with a recap");
  await expectAccessible(visitor, "past event with a recap");
  await shot(visitor, "past-event");
  await visitor.context().route("https://www.instagram.com/**", (r) => r.fulfill({ contentType: "text/html", body: "<title>The post</title>" }));
  const [tab] = await Promise.all([visitor.waitForEvent("popup"), recapLink(visitor).click()]);
  await expect(tab).toHaveURL(POST);
  expect(await tab.evaluate(() => [window.opener, document.referrer])).toEqual([null, ""]);
  await visitor.context().close();

  // Taken off again.
  await save("");
  await expect(page.getByText("Saved!")).toBeVisible();
  expect(await recapOf(ev.id)).toBeNull();

  const owner = await (await browser.newContext({ viewport: page.viewportSize()! })).newPage();
  await signIn(owner, SEEDED.owner, `/officer/activity?event=${ev.id}`);
  const rows = owner.getByRole("list", { name: "Activity" }).locator("> li");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).getByRole("listitem")).toHaveText([`Recap link: ${POST} → none`]);
  await expect(rows.nth(1).getByRole("listitem")).toHaveText([`Recap link: none → ${POST}`]);
  await expectLayoutOk(owner, "activity log with a recap link");
  await owner.context().close();
});

test("no recap before the end, on a cancelled event, or without a link; and the link isn't in the page yet", async ({ page }) => {
  const live = await createEvent({ title: "Recap too early" });
  const ahead = await createEvent({ title: "Recap ahead", startMin: 3000, endMin: 3100 });
  const cancelled = await createEvent({ title: "Recap cancelled", startMin: -300, endMin: -180 });
  const none = await createEvent({ title: "Recap none", startMin: -300, endMin: -180 });
  for (const e of [live, ahead, cancelled]) await updateEvent(e.id, { recap_url: POST });
  await updateEvent(cancelled.id, { state: "cancelled" });
  for (const e of [live, ahead, cancelled, none]) {
    await page.goto(`/events/${e.id}`);
    await expect(page.getByRole("heading", { level: 1, name: e.title })).toBeVisible();
    await expect(page.getByTestId("event-actions")).toBeVisible(); // everything late has arrived
    await expect(recapLink(page)).toHaveCount(0);
    expect(await (await page.request.get(`/events/${e.id}`)).text()).not.toContain("instagram.com/p/Abc");
  }
});

test("the facts stay put when the recap button arrives (TikTok)", async ({ page }) => {
  const ev = await createEvent({ title: "Recap steady", startMin: -300, endMin: -180, location: "BBB 1670" });
  await updateEvent(ev.id, { recap_url: "https://vm.tiktok.com/ZMabc/" });
  await page.addInitScript(() => {
    const seen: number[] = [];
    Object.assign(window, { seen });
    const look = () => {
      const el = document.querySelector("main article dl");
      if (el) seen.push(Math.round(el.getBoundingClientRect().top + scrollY));
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await page.goto(`/events/${ev.id}`);
  await expect(recapLink(page)).toHaveAccessibleName(/on TikTok/);
  await page.waitForTimeout(500);
  expect([...new Set(await page.evaluate(() => (window as unknown as { seen: number[] }).seen))]).toHaveLength(1);
});
