// Link previews: an event's shows a picture with its title, date, place and
// cover, a new one after an edit; the home page has its own.
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import type { APIRequestContext } from "@playwright/test";
import sharp from "sharp";
import { admin, createEvent, updateEvent, SEEDED } from "./support/db";
import { expect, signIn, test } from "./support/fixtures";

test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop", "the same for every screen"));

const BOT = { "user-agent": "facebookexternalhit/1.1 Facebot Twitterbot/1.0" };
async function preview(request: APIRequestContext, path: string) {
  const html = await (await request.get(path, { headers: BOT })).text();
  const head = html.slice(0, html.indexOf("</head>"));
  const tag = (name: string) => head.match(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`))?.[1].replaceAll("&amp;", "&");
  return { image: tag("og:image")!, twitter: tag("twitter:image")!, alt: tag("og:image:alt"), width: tag("og:image:width"), height: tag("og:image:height"), card: tag("twitter:card") };
}
async function picture(request: APIRequestContext, url: string) {
  const res = await request.get(url);
  expect(res.status(), url).toBe(200);
  expect(res.headers()["content-type"]).toBe("image/jpeg");
  const bytes = await res.body();
  const { width, height, format } = await sharp(bytes).metadata();
  expect({ width, height, format }).toEqual({ width: 1200, height: 630, format: "jpeg" });
  expect(bytes.length).toBeLessThan(300_000);
  return bytes;
}
const alerts = async () => ((await (await fetch("http://127.0.0.1:3297/received")).json()) as unknown[]).length;
/** The colour near the top, right of the logo, where the cover shows through. */
const colour = async (b: Buffer) => [...(await sharp(b).extract({ left: 800, top: 150, width: 40, height: 20 }).resize(1, 1).raw().toBuffer())];
const save = (name: string, bytes: Buffer) => {
  if (!process.env.SHOTS) return;
  mkdirSync("design/exports/share-cards", { recursive: true });
  writeFileSync(`design/exports/share-cards/${name}.jpg`, bytes);
};

test("an event's preview: its own picture, a new one after an edit, none once it's archived", async ({ page, request }) => {
  const ev = await createEvent({ title: "Winter Game Night", startMin: 60 * 24 * 9, endMin: 60 * 24 * 9 + 120, location: "BBB 1670" });
  const first = await preview(request, `/events/${ev.id}`);
  expect(first.image).toMatch(new RegExp(`^http://localhost:3200/events/${ev.id}/card\\.jpg\\?v=[a-z0-9]+$`));
  expect(first.twitter).toBe(first.image);
  expect(first).toMatchObject({ width: "1200", height: "630", card: "summary_large_image" });
  expect(first.alt).toMatch(/^Winter Game Night\. .+, BBB 1670$/);
  const a = await picture(request, first.image);
  save("event", a);

  // An officer cancels it: the address changes, so apps ask again, and so does the picture.
  page.on("dialog", (d) => d.accept());
  await signIn(page, SEEDED.officer, `/officer/events/${ev.id}?tab=details`);
  await page.getByRole("button", { name: "Cancel event" }).click();
  await expect(page.getByTestId("live-count").locator("..")).toContainText("Cancelled");
  await expect.poll(async () => (await preview(request, `/events/${ev.id}`)).image).not.toBe(first.image);
  const second = await preview(request, `/events/${ev.id}`);
  expect(second.alt).toMatch(/^Cancelled: Winter Game Night/);
  const b = await picture(request, second.image);
  expect(b.equals(a)).toBe(false);
  save("event-cancelled", b);

  await page.getByRole("button", { name: "Archive event" }).click();
  await expect.poll(async () => (await request.get(`/events/${ev.id}/card.jpg`)).status()).toBe(404);
  for (const id of [randomUUID(), "nope"]) expect((await request.get(`/events/${id}/card.jpg`)).status()).toBe(404);
});

test("an uploaded cover is on it, WebP too; one that can't be read gives a default cover", async ({ request }) => {
  for (const [ext, background] of [["webp", "#ff00ff"], ["png", "#00ff00"]] as const) {
    const path = `covers/${randomUUID()}.${ext}`;
    const image = await sharp({ create: { width: 1600, height: 800, channels: 3, background } }).toFormat(ext).toBuffer();
    expect((await admin.storage.from("event-flyers").upload(path, image, { contentType: `image/${ext}` })).error).toBeNull();
    const ev = await createEvent({ title: `Cover ${ext}`, startMin: 60 * 24 * 12, endMin: 60 * 24 * 12 + 60 });
    await updateEvent(ev.id, { cover_path: path, cover_width: 1600, cover_height: 800 });
    const [r, g, b] = await colour(await picture(request, `/events/${ev.id}/card.jpg`));
    if (ext === "webp") expect(Math.min(r, b)).toBeGreaterThan(g + 50);
    else expect(g).toBeGreaterThan(Math.max(r, b) + 50);
  }
  const ev = await createEvent({ title: "Lost cover", startMin: 60 * 24 * 12, endMin: 60 * 24 * 12 + 60 });
  await updateEvent(ev.id, { cover_path: `covers/${randomUUID()}.jpg`, cover_width: 1600, cover_height: 800 });
  // Handled, so it isn't a crash: no error alert about it.
  const before = await alerts();
  await picture(request, `/events/${ev.id}/card.jpg`);
  await new Promise((r) => setTimeout(r, 500));
  expect(await alerts()).toBe(before);
});

test("long titles, emoji and other alphabets still give a picture", async ({ request }) => {
  const titles = {
    long: "Winter Game Jam Kickoff 🎮 with a Very Long Title about Teams, Themes, Pizza and Prizes, All Night",
    "one-word": "W".repeat(120),
    "other-alphabet": "ゲームの夜 Игровая ночь",
  };
  for (const [name, title] of Object.entries(titles)) {
    const ev = await createEvent({ title, startMin: 60 * 24 * 15, endMin: 60 * 24 * 16, location: "Duderstadt Center, Design Lab 1, 2281 Bonisteel Boulevard, second floor, by the stairs" });
    save(`event-${name}`, await picture(request, `/events/${ev.id}/card.jpg`));
  }
});

test("the home page and pages without their own share the club's card", async ({ request }) => {
  const home = await preview(request, "/");
  expect(home.image).toContain("/opengraph-image.jpg");
  expect(home.twitter).toContain("/twitter-image.jpg");
  save("home", await picture(request, home.image));
  for (const path of ["/events", "/links", "/about"]) {
    const p = await preview(request, path);
    expect(p.image, path).toBe("http://localhost:3200/opengraph-image.jpg");
    await picture(request, p.image);
  }
  expect((await preview(request, "/join")).image).toMatch(/\/join\/opengraph-image/);
});
