// Link-preview cards (src/lib/share-card.ts). Run: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { ImageResponse } from "next/og.js";
import sharp from "sharp";
import { CARD, cardText, cardVersion, eventCard, titleSize } from "../src/lib/share-card.ts";

const file = (p) => readFileSync(new URL(`../${p}`, import.meta.url));
const card = { title: "Game Night", when: "Sat, Jan 9 · 6:00 – 8:00 PM", place: "BBB 1670", cancelled: false };
const texts = (n) => (typeof n === "string" ? [n] : [n.props.children ?? []].flat().flatMap(texts));

const fonts = [
  { name: "Inter", data: file("src/assets/fonts/Inter-SemiBold.ttf"), weight: 600 },
  { name: "Montserrat", data: file("src/assets/fonts/Montserrat-ExtraBold.ttf"), weight: 800 },
];
const wordmark = `data:image/png;base64,${file("src/assets/brand/wordmark-white.png").toString("base64")}`;
async function draw(e, color = "#ffffff") {
  const cover = await sharp({ create: { ...CARD, channels: 3, background: color } }).jpeg().toBuffer();
  const png = await new ImageResponse(eventCard(e, { cover: `data:image/jpeg;base64,${cover.toString("base64")}`, wordmark }), { ...CARD, fonts }).arrayBuffer();
  return sharp(Buffer.from(png)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
}
const luminance = ([r, g, b]) => [r, g, b].map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);

describe("share card", () => {
  it("says what, when and where, and nothing else", () => {
    assert.deepEqual(texts(eventCard(card, { cover: "c", wordmark: "w" })), ["Game Night", card.when, "BBB 1670"]);
    assert.deepEqual(texts(eventCard({ ...card, cancelled: true, place: " " }, { cover: "c", wordmark: "w" })), ["Cancelled", "Game Night", card.when, "Location TBA"]);
  });
  it("leaves out emoji, which its fonts don't have", () => {
    assert.equal(cardText("🎮 Game\n Night 👩🏽‍💻 🇺🇸 #1!"), "Game Night #1!");
    assert.equal(cardText("Café 1️⃣"), "Café 1");
    assert.equal(texts(eventCard({ ...card, title: "🎮" }, { cover: "c", wordmark: "w" }))[0], "Event");
  });
  it("gets a new version when anything on it changes, and only then", () => {
    const v = cardVersion(card, "a");
    assert.equal(cardVersion({ ...card }, "a"), v);
    const others = [{ title: "Game Nights" }, { when: "x" }, { place: "x" }, { cancelled: true }].map((c) => cardVersion({ ...card, ...c }, "a"));
    assert.equal(new Set([v, ...others, cardVersion(card, "b")]).size, 6);
    assert.match(v, /^[a-z0-9]+$/);
  });
  it("longer titles get smaller letters", () => {
    const sizes = [5, 30, 60, 120].map((n) => titleSize("x".repeat(n)));
    assert.deepEqual(sizes, [...sizes].sort((a, b) => b - a));
  });
  it("stays readable on a white cover, and long text stays inside", async () => {
    const long = { title: "Wwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwww ".repeat(3), when: "Fri, Jan 9, 6:00 PM – Sat, Jan 10, 11:00 AM", place: "A very long place ".repeat(12), cancelled: false };
    const { data, info } = await draw(long);
    assert.deepEqual([info.width, info.height], [CARD.width, CARD.height]);
    const at = (x, y) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
    // Behind the words (the left margin, from the top of three lines of title down): 4.5 to 1 against the date's maize.
    const maize = luminance([240, 196, 19]);
    for (let y = 300; y < CARD.height; y += 5) {
      const ratio = (maize + 0.05) / (luminance(at(20, y)) + 0.05);
      assert.ok(ratio >= 4.5, `${ratio.toFixed(1)}:1 at ${y}`);
      // Nothing in the right margin either: the same shade as the left one.
      assert.deepEqual(at(CARD.width - 20, y), at(20, y), `text reaches the edge at ${y}`);
    }
    // The logo, top left.
    assert.ok(1.05 / (luminance(at(20, 90)) + 0.05) >= 3, "logo");
  });
  it("the small font has no pair spacing: next/og draws it but doesn't measure it, which left a gap after \"Tue,\"", () => {
    const font = file("src/assets/fonts/Inter-SemiBold.ttf");
    const tables = Array.from({ length: font.readUInt16BE(4) }, (_, i) => font.toString("latin1", 12 + i * 16, 16 + i * 16));
    assert.ok(tables.includes("glyf"));
    assert.ok(!tables.includes("GPOS") && !tables.includes("kern"), tables.join(" "));
  });
  it("the home page's card is ready: 1200 × 630, small enough for every app", async () => {
    for (const name of ["opengraph-image.jpg", "twitter-image.jpg"]) {
      const bytes = file(`src/app/${name}`);
      const { width, height, format } = await sharp(bytes).metadata();
      assert.deepEqual({ width, height, format }, { ...CARD, format: "jpeg" });
      assert.ok(bytes.length < 300_000);
    }
  });
});
