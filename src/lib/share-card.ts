// The pictures link previews show (iMessage, Discord, GroupMe...): one design
// for every event and for the home page. Plain elements for next/og's
// ImageResponse, so scripts/make-home-card.mjs draws with the same code.
// Only flexbox works there. No imports: the unit tests run this file directly.

export const CARD = { width: 1200, height: 630 };
/** Change this when the design changes, so apps fetch the new cards. */
const DESIGN = 1;

const NAVY = "#061525";
const WHITE = "#f5f7fa";
const SOFT = "#d3dfe9";
const MAIZE = "#f0c413";
const RED = "#f87171";

type Style = Record<string, string | number>;
export type CardNode = { type: string; key: null; props: Record<string, unknown> };
const box = (style: Style, ...children: (CardNode | string | null)[]): CardNode => {
  const inside = children.filter((c) => c !== null);
  // Text has to be the only child, not a list of one.
  return { type: "div", key: null, props: { style: { display: "flex", ...style }, children: inside.length === 1 ? inside[0] : inside } };
};
const img = (src: string, width: number, height: number, style: Style = {}): CardNode => ({ type: "img", key: null, props: { src, width, height, style } });

/** Pictures as data: URLs. */
export type CardArt = { cover: string; wordmark: string };
export type EventCard = { title: string; when: string; place: string; cancelled: boolean };

/** What the card's fonts can't draw (emoji) goes; spaces are tidied. */
export function cardText(text: string) {
  return text
    .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200d\u20e3\ufe0e\ufe0f]/gu, " ")
    .replace(/[\p{C}\s]+/gu, " ")
    .trim();
}

/** Long titles get smaller letters; past three lines they end in "…". */
export const titleSize = (title: string) => (title.length <= 22 ? 92 : title.length <= 44 ? 76 : title.length <= 80 ? 62 : 52);

/** Changes whenever the card would look different, so apps don't keep an old one. */
export function cardVersion(card: EventCard, coverSrc: string) {
  let h = 0x811c9dc5;
  for (const ch of JSON.stringify([DESIGN, card.title, card.when, card.place, card.cancelled, coverSrc])) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

const backdrop = (cover: string, shade: string) => [
  img(cover, CARD.width, CARD.height, { position: "absolute", top: 0, left: 0 }),
  box({ position: "absolute", top: 0, left: 0, width: CARD.width, height: CARD.height, backgroundImage: shade }),
];
const frame = (...children: CardNode[]) => box({ position: "relative", width: CARD.width, height: CARD.height, backgroundColor: NAVY, color: WHITE, fontFamily: "Inter" }, ...children);

export function eventCard(e: EventCard, art: CardArt): CardNode {
  const title = cardText(e.title) || "Event";
  const place = cardText(e.place) || "Location TBA";
  const oneLine: Style = { display: "block", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 1072 };
  return frame(
    ...backdrop(art.cover, "linear-gradient(180deg, rgba(6,21,37,0.72) 0%, rgba(6,21,37,0.42) 26%, rgba(6,21,37,0.84) 54%, rgba(6,21,37,0.96) 100%)"),
    box(
      { position: "absolute", top: 0, left: 0, width: CARD.width, height: CARD.height, flexDirection: "column", justifyContent: "space-between", padding: "52px 64px 56px" },
      box(
        { width: "100%", justifyContent: "space-between", alignItems: "center" },
        img(art.wordmark, 330, Math.round((330 * WORDMARK.height) / WORDMARK.width)),
        e.cancelled ? box({ backgroundColor: RED, color: NAVY, fontFamily: "Montserrat", fontSize: 36, padding: "10px 28px", borderRadius: 14 }, "Cancelled") : null,
      ),
      box(
        { flexDirection: "column" },
        box({ display: "block", fontFamily: "Montserrat", fontSize: titleSize(title), lineHeight: 1.08, letterSpacing: "-0.02em", lineClamp: 3, wordBreak: "break-word", maxWidth: 1072, ...(e.cancelled ? { color: SOFT } : {}) }, title),
        box({ ...oneLine, marginTop: 26, fontSize: 40, color: e.cancelled ? SOFT : MAIZE, ...(e.cancelled ? { textDecoration: "line-through" } : {}) }, e.when),
        box({ ...oneLine, marginTop: 10, fontSize: 36, color: SOFT }, place),
      ),
    ),
  );
}

/** src/assets/brand/wordmark-white.png and tagline-white.png. */
const WORDMARK = { width: 800, height: 95 };
const TAGLINE = { width: 1000, height: 180 };

export function homeCard(art: { cover: string; tagline: string }): CardNode {
  return frame(
    ...backdrop(art.cover, "linear-gradient(180deg, rgba(6,21,37,0.62) 0%, rgba(6,21,37,0.74) 45%, rgba(6,21,37,0.95) 100%)"),
    box(
      { position: "absolute", top: 0, left: 0, width: CARD.width, height: CARD.height, flexDirection: "column", alignItems: "center", justifyContent: "center" },
      img(art.tagline, 900, Math.round((900 * TAGLINE.height) / TAGLINE.width)),
      box({ marginTop: 62, fontSize: 42 }, "Game nights, workshops and game jams"),
      box({ marginTop: 12, fontSize: 36, color: MAIZE }, "Free for all U-M students"),
    ),
  );
}
