"use client";

import type { Word } from "d3-cloud";
import { useEffect, useMemo, useRef, useState } from "react";
import { cloudColors, cloudFontSize, seededRandom, wordCloud, wordRotation, type CloudWord } from "@/lib/word-cloud";

type Placed = { word: string; count: number; x: number; y: number; size: number; rotate: number; color: string };
type Layer = { key: number; words: Placed[]; width: number; height: number; leaving: boolean };

const FADE_MS = 350;
/** Phones get a simpler cloud. */
const PHONE_WORDS = 18;
const WORDS = 45;

/**
 * A packed word cloud (d3-cloud 1.2.7): the words of the answers an officer tapped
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
      const { default: cloud } = await import("d3-cloud");
      if (cancelled) return;
      const placed = layout(cloud, words, size.width, size.height, seed, family);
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

type CloudWord1 = Word & { count: number; color: string };

/**
 * The seeded random source, except that the first two draws (where d3-cloud
 * starts the first, biggest word) are the exact middle.
 */
function centerFirst(random: () => number): () => number {
  let calls = 0;
  return () => (calls++ < 2 ? 0.5 : random());
}

/**
 * Places the words (most common first, the first in the middle) at the
 * biggest sizes where every one of them fits; if they never all fit, the
 * attempt that placed the most. d3-cloud 1.x runs the whole layout inside
 * start() when timeInterval is Infinity, so this is synchronous.
 */
function layout(
  cloud: typeof import("d3-cloud"),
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
    const input: CloudWord1[] = words.map((w, rank) => ({
      text: w.word,
      count: w.count,
      color: colors[rank],
      size: cloudFontSize(w.weight, max, Math.min(min, max)),
      rotate: wordRotation(seed, w.word, rank),
    }));
    let placed: CloudWord1[] = [];
    cloud<CloudWord1>()
      .size([width, height])
      .words(input)
      .font(family)
      .fontWeight(800)
      .fontSize((d) => d.size!)
      .rotate((d) => d.rotate!)
      // A gap that grows with the word, so big neighbors never read as one word.
      .padding((d) => Math.max(2, Math.round(d.size! * 0.07)))
      .spiral("archimedean")
      .random(centerFirst(seededRandom(seed)))
      .timeInterval(Infinity)
      .on("end", (tags) => (placed = tags))
      .start();
    const out = placed.map((d) => ({ word: d.text!, count: d.count, x: d.x!, y: d.y!, size: d.size!, rotate: d.rotate!, color: d.color }));
    if (out.length > best.length) best = out;
    if (out.length === words.length) return out;
    max *= 0.92;
  }
  return best;
}
