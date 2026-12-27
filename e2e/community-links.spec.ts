// The club's links with TikTok among them: its icon and wording, the order, and
// the footer's row of icons on narrow phones. Officers edit the links on
// /officer/content, so this adds TikTok the same way, and puts them back after.
import { admin, SEEDED } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, isPhone, signIn, test } from "./support/fixtures";

type Row = { position: number; label: string; url: string; blurb: string; visible: boolean };
let before: Row[] = [];

test.beforeEach(async () => {
  before = (await admin.from("community_links").select("position, label, url, blurb, visible").order("position")).data as Row[];
});
test.afterEach(async ({ request }) => {
  await admin.from("community_links").delete().gte("position", 0);
  expect((await admin.from("community_links").insert(before)).error).toBeNull();
  // The site's cached copy too, for the tests after this one.
  expect((await request.post("/api/refresh", { data: { tag: "site-content" }, headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` } })).status()).toBe(200);
});

test("an officer adds TikTok second: the footer and Links show it, 44px to tap at every width", async ({ page, browser }) => {
  await signIn(page, SEEDED.officer, "/officer/content");
  const form = page.getByRole("region", { name: "Links" });
  await form.getByRole("button", { name: "Add link" }).click();
  await form.getByLabel("Label").last().fill("TikTok");
  await form.getByLabel("URL").last().fill("https://www.tiktok.com/@robloxatum");
  await form.getByLabel(/Short description/).last().fill("Clips from our events");
  for (let i = 0; i < 5; i++) await form.getByRole("button", { name: "Move TikTok up" }).click();
  await form.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await admin.from("community_links").select("label").eq("position", 1).single()).data?.label).toBe("TikTok");

  const context = await browser.newContext({ viewport: page.viewportSize()! });
  const visitor = await context.newPage();
  const names = ["Instagram", "TikTok", "GroupMe", "Discord", "Roblox Group", "LinkedIn", "Maize Pages"].map((l) => `${l} (opens in a new tab)`);
  const icons = visitor.locator("footer ul").first().getByRole("link");
  await expect(async () => {
    await visitor.goto("/links");
    await expect(icons).toHaveCount(7, { timeout: 1_000 });
  }).toPass();
  expect(await icons.evaluateAll((all) => all.map((a) => a.getAttribute("aria-label")))).toEqual(names);
  await expect(icons.nth(1)).toHaveAttribute("href", "https://www.tiktok.com/@robloxatum");
  await expect(visitor.locator("main").getByRole("link", { name: /^TikTok/ })).toHaveAttribute("target", "_blank");
  await expectLayoutOk(visitor, "links with TikTok");
  await expectAccessible(visitor, "links with TikTok");

  const rows = isPhone(page) ? { 320: [4, 3], 358: [4, 3], 360: [7], 375: [7], 430: [7] } : { 640: [4, 3], 768: [7], 1280: [7] };
  for (const [width, expected] of Object.entries(rows)) {
    await visitor.setViewportSize({ width: Number(width), height: 700 });
    const boxes = await icons.evaluateAll((all) => all.map((a) => a.getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, w: r.width, h: r.height, right: r.right })));
    for (const b of boxes) {
      expect(b.w, `${width}px wide`).toBeGreaterThanOrEqual(44);
      expect(b.h, `${width}px wide`).toBeGreaterThanOrEqual(44);
      expect(b.right, `${width}px wide`).toBeLessThanOrEqual(Number(width) - 16);
    }
    const perRow = [...Map.groupBy(boxes, (b) => Math.round(b.y)).values()].map((r) => r.length);
    console.log(`footer icons at ${width}px: ${perRow.join(" + ")}`);
    if (expected) expect(perRow, `${width}px wide`).toEqual(expected);
  }
  await context.close();
});
