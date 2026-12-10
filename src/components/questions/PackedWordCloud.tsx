"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { cloudColors, cloudFontSize, seededRandom, wordCloud, wordRotation, type CloudWord } from "@/lib/word-cloud";

type Placed = { word: string; count: number; x: number; y: number; size: number; rotate: number; color: string };
type Layer = { key: number; words: Placed[]; width: number; height: number; leaving: boolean };

const FADE_MS = 350;
/** Phones get a simpler cloud. */
const PHONE_WORDS = 18;
const WORDS = 45;

/**
 * A packed word cloud (d3-cloud): the words of the answers an officer tapped
 * Show, packed tightly into the box, the most common word biggest and in the
 * middle; about 30% stand on end (never other angles); club colors only.
 * Montserrat, measured once the font has loaded. Seeded by the question, so
 * the same answers always give the same cloud; when answers arrive it lays
 * out again and fades across rather than jumping. Only words that fit are
 * drawn (sizes shrink until they all do), so none is ever cut off.
 * Plain text only (SVG text).
 */
export function PackedWordCloud({ texts, seed, empty }: { texts: string[]; seed: string; empty: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [layers, setLayers] = useState<Layer[]>([]);
  const keyRef = useRef(0);

  // The box's size, in whole pixels.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize((s) => (s && s.width === Math.floor(width) && s.height === Math.floor(height) ? s : { width: Math.floor(width), height: Math.floor(height) }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const limit = size && size.width < 640 ? PHONE_WORDS : WORDS;
  const words = useMemo(() => wordCloud(texts, limit), [texts, limit]);
  // Lay out again only when the words, their counts or the box change.
  const signature = words.map((w) => `${w.word}:${w.count}`).join(" ");

  useEffect(() => {
    if (!size || size.width < 40 || size.height < 40) return;
    let cancelled = false;
    void (async () => {
      const family = getComputedStyle(box.current!).fontFamily;
      // Measure with Montserrat itself, not a fallback.
      await document.fonts?.load(`800 32px ${family}`).catch(() => {});
      await document.fonts?.ready;
      const { default: CloudLayout } = await import("d3-cloud");
      if (cancelled) return;
      const placed = layout(CloudLayout, words, size.width, size.height, seed, family);
      const key = ++keyRef.current;
      setLayers((prev) => [...prev.filter((l) => !l.leaving).map((l) => ({ ...l, leaving: true })), { key, words: placed, ...size, leaving: false }]);
      setTimeout(() => !cancelled && setLayers((prev) => prev.filter((l) => !l.leaving)), FADE_MS);
    })();
    return () => {
      cancelled = true;
    };
    // `words` is covered by `signature`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, size, seed]);

  return (
    <div ref={box} className="relative h-full w-full font-display">
      {words.length === 0 ? (
        <p className="grid h-full place-items-center text-center text-lg text-fg-2 sm:text-3xl">{empty}</p>
      ) : (
        layers.map((l) => (
          <svg
            key={l.key}
            width={l.width}
            height={l.height}
            viewBox={`${-l.width / 2} ${-l.height / 2} ${l.width} ${l.height}`}
            className={`absolute inset-0 overflow-hidden ${l.leaving ? "motion-safe:animate-[epic-fade-out_350ms_ease-in_both]" : "motion-safe:animate-[epic-fade-in_350ms_ease-out_both]"}`}
            role={l.leaving ? undefined : "list"}
            aria-label={l.leaving ? undefined : "Word cloud"}
            aria-hidden={l.leaving || undefined}
            data-testid={l.leaving ? undefined : "word-cloud"}
          >
            {l.words.map((w) => (
              <text
                key={w.word}
                role="listitem"
                data-count={w.count}
                textAnchor="middle"
                transform={`translate(${w.x},${w.y}) rotate(${w.rotate})`}
                fill={w.color}
                style={{ fontSize: w.size, fontWeight: 800 }}
              >
                {w.word}
              </text>
            ))}
          </svg>
        ))
      )}
    </div>
  );
}

/**
 * Places the words (most common first, the first in the middle) at the
 * biggest sizes where every one of them fits; if they never all fit, the
 * attempt that placed the most.
 */
function layout(
  CloudLayout: typeof import("d3-cloud").default,
  words: CloudWord[],
  width: number,
  height: number,
  seed: string,
  family: string,
): Placed[] {
  const colors = cloudColors(words);
  // Start big (the top word half the height, less if it's long) and shrink
  // until every word fits: the cloud fills the box.
  let max = Math.min(height * 0.5, (width * 1.9) / Math.max(4, words[0]?.word.length ?? 4), 260);
  let best: Placed[] = [];
  for (let attempt = 0; attempt < 20 && max >= 8; attempt++) {
    const min = Math.max(10, max * 0.17);
    const cloud = new CloudLayout().size([width, height]).overflow(false).random(seededRandom(seed)).strategy("archimedean");
    const placed: Placed[] = [];
    words.forEach((w, rank) => {
      const size = cloudFontSize(w.weight, max, Math.min(min, max));
      const rotate = wordRotation(seed, w.word, rank);
      // A gap that grows with the word, so big neighbors never read as one word.
      const sprite = cloud.getSprite(w.word, { font: family, weight: 800, size, rotate, padding: Math.max(2, Math.round(size * 0.07)) });
      if (!sprite) return;
      const at = cloud.place(sprite, rank === 0 ? { x: 0, y: 0 } : undefined);
      if (at) placed.push({ word: w.word, count: w.count, x: at.x, y: at.y, size, rotate, color: colors[rank] });
    });
    if (placed.length > best.length) best = placed;
    if (placed.length === words.length) return placed;
    max *= 0.92;
  }
  return best;
}
