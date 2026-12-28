import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { cacheLife } from "next/cache";
import { ImageResponse } from "next/og";
import type { ReactElement } from "react";
import sharp from "sharp";
import { DEFAULT_COVERS, preferredCover } from "./covers";
import { FLYER_MAX_BYTES } from "./flyers";
import { CARD, type EventCard, eventCard } from "./share-card";
import { supabaseUrl } from "./supabase/env";

const asset = (...path: string[]) => readFile(join(process.cwd(), "src", "assets", ...path));

/** A default cover from public/art/covers (only those: never another path), or an uploaded one from our Storage. */
async function coverBytes(src: string): Promise<Buffer> {
  const own = DEFAULT_COVERS.find((c) => src === `/art/covers/${encodeURIComponent(c.file)}`);
  if (own) return readFile(join(process.cwd(), "public", "art", "covers", own.file));
  if (!src.startsWith(`${supabaseUrl.replace(/\/$/, "")}/storage/v1/object/public/`)) throw new Error("Not a cover");
  const res = await fetch(src, { redirect: "error", signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Cover: status ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > FLYER_MAX_BYTES) throw new Error("Cover too large");
  return bytes;
}

/** The card as a JPEG, in base64. Kept, so one card
 * is drawn once, not for every app that asks. Null: the cover can't be read. */
async function draw(card: EventCard, coverSrc: string): Promise<string | null> {
  "use cache";
  const cover = await coverBytes(coverSrc)
    .then((b) => sharp(b).rotate().resize(CARD.width, CARD.height, { fit: "cover" }).flatten({ background: "#061525" }).jpeg({ quality: 90 }).toBuffer())
    .catch((e) => {
      console.error("Share card: couldn't read a cover:", e instanceof Error ? e.message : e);
      return null;
    });
  if (!cover) {
    // Not thrown: that would count as a crash and send an error alert.
    cacheLife("minutes");
    return null;
  }
  cacheLife("days"); // the same words and cover always give the same card
  const [wordmark, inter, montserrat] = await Promise.all([
    asset("brand", "wordmark-white.png"),
    asset("fonts", "Inter-SemiBold.ttf"),
    asset("fonts", "Montserrat-ExtraBold.ttf"),
  ]);
  const art = { cover: `data:image/jpeg;base64,${cover.toString("base64")}`, wordmark: `data:image/png;base64,${wordmark.toString("base64")}` };
  const png = await new ImageResponse(eventCard(card, art) as unknown as ReactElement, {
    ...CARD,
    fonts: [
      { name: "Inter", data: inter, weight: 600 },
      { name: "Montserrat", data: montserrat, weight: 800 },
    ],
  }).arrayBuffer();
  // A PNG of this is about 1 MB; some apps show no preview over a few hundred KB.
  return (await sharp(Buffer.from(png)).jpeg({ quality: 84, mozjpeg: true }).toBuffer()).toString("base64");
}

/** With a default cover if the event's own can't be read. */
export async function drawShareCard(card: EventCard, coverSrc: string | null, eventId: string) {
  const fallback = DEFAULT_COVERS[preferredCover(eventId, DEFAULT_COVERS.length)];
  const spare = `/art/covers/${encodeURIComponent(fallback.file)}`;
  const jpg = (coverSrc && (await draw(card, coverSrc))) || (await draw(card, spare));
  if (!jpg) throw new Error("No cover could be read");
  return Buffer.from(jpg, "base64");
}
