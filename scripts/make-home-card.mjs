#!/usr/bin/env node
// Draws the home page's link preview: node scripts/make-home-card.mjs
// Writes src/app/opengraph-image.jpg and twitter-image.jpg. Run it again after
// changing homeCard() in src/lib/share-card.ts.
import { readFileSync, writeFileSync } from "node:fs";
import { ImageResponse } from "next/og.js";
import sharp from "sharp";
import { CARD, homeCard } from "../src/lib/share-card.ts";

const at = (path) => new URL(`../${path}`, import.meta.url);
const read = (path) => readFileSync(at(path));
const cover = await sharp(read("public/art/covers/sky-citadel.webp")).resize(CARD.width, CARD.height, { fit: "cover" }).jpeg({ quality: 90 }).toBuffer();
const card = homeCard({
  cover: `data:image/jpeg;base64,${cover.toString("base64")}`,
  tagline: `data:image/png;base64,${read("src/assets/brand/tagline-white.png").toString("base64")}`,
});
const png = await new ImageResponse(card, {
  ...CARD,
  fonts: [
    { name: "Inter", data: read("src/assets/fonts/Inter-SemiBold.ttf"), weight: 600 },
    { name: "Montserrat", data: read("src/assets/fonts/Montserrat-ExtraBold.ttf"), weight: 800 },
  ],
}).arrayBuffer();
const jpg = await sharp(Buffer.from(png)).jpeg({ quality: 84, mozjpeg: true }).toBuffer();
for (const name of ["opengraph-image.jpg", "twitter-image.jpg"]) writeFileSync(at(`src/app/${name}`), jpg);
console.log(`${Math.round(jpg.length / 1024)} KB`);
