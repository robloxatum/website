// Word cloud for live-question answers on the projector: which words come up
// most. Built in the browser from the answer texts officers already see (never
// the hidden ones, never who sent them). No runtime imports: the unit tests
// run this file with Node.

/** Common words that would crowd out the interesting ones. */
const STOP_WORDS = new Set(
  (
    "a an and are as at be but by can could did do does for from had has have he her his i if in into is it its " +
    "just me more most my no not of on or our she so some than that the their them then there these they this " +
    "to too us very was we were what when where which who why will with would you your yours i'm im it's its " +
    "don't dont lot lots really"
  ).split(" "),
);

export type CloudWord = {
  word: string;
  /** How many answers use it (each answer counts a word once). */
  count: number;
  /** 0 (least common shown) to 1 (most common), for the font size. */
  weight: number;
};

/** Words in one answer, lowercased, without punctuation. Each word once. */
export function answerWords(text: string): string[] {
  const words = text
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[’‘]/g, "'")
    .split(/[^\p{L}\p{N}']+/u)
    .map((w) => w.replace(/^'+|'+$/g, ""))
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
  return [...new Set(words)];
}

/**
 * The `limit` most common words, most common first (ties: alphabetical, so the
 * cloud doesn't jump around as answers arrive).
 */
export function wordCloud(texts: string[], limit = 40): CloudWord[] {
  const counts = new Map<string, number>();
  for (const t of texts) for (const w of answerWords(t)) counts.set(w, (counts.get(w) ?? 0) + 1);
  const top = [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit);
  if (top.length === 0) return [];
  const max = top[0][1];
  const min = top[top.length - 1][1];
  return top.map(([word, count]) => ({ word, count, weight: max === min ? 1 : (count - min) / (max - min) }));
}

/**
 * Display order: the most common word in the middle, the rest alternating out
 * to either side, so a centered, wrapping row looks like a cloud.
 */
export function cloudOrder<T>(words: T[]): T[] {
  const out: T[] = [];
  words.forEach((w, i) => (i % 2 === 0 ? out.push(w) : out.unshift(w)));
  return out;
}

// --- Packed word cloud (the live presenter) --------------------------------
// Pure helpers for the packed layout (d3-cloud places the words in the
// browser): a seeded random source so the same answers always give the same
// cloud, which words stand on end, their colors and their sizes.

/** The club palette for the packed cloud: maize for the top words, then white, light blue, steel blue. */
export const CLOUD_COLORS = {
  top: "#F2C40F",
  high: "#FFFFFF",
  mid: "#A9CFF5",
  // Steel blue, a shade lighter than #4682B4 so small words keep 4.5:1 on the background.
  low: "#5B95C8",
} as const;

/** A 32-bit hash of a string (FNV-1a). */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Numbers in [0, 1), the same sequence every time for the same seed (mulberry32). */
export function seededRandom(seed: string): () => number {
  let a = hashString(seed);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 0 (across) or 90 (on end), about 30% on end. Fixed per word and question,
 * so a word doesn't flip as answers arrive. The top word is always across.
 */
export function wordRotation(seed: string, word: string, rank: number): 0 | 90 {
  if (rank === 0) return 0;
  return hashString(`${seed}\u0000${word}`) % 100 < 30 ? 90 : 0;
}

/**
 * A color per word (most common first): maize for the top tenth (and any word
 * tied with them, unless every word ties), then by rank white, light blue and
 * steel blue, so the many words used once still get a mix. Never brighter for
 * a rarer word.
 */
export function cloudColors(words: { count: number }[]): string[] {
  const n = words.length;
  if (n === 0) return [];
  const minCount = words[n - 1].count;
  const topCut = Math.max(1, Math.ceil(n * 0.1));
  const lastTop = words[topCut - 1].count;
  return words.map((w, i) => {
    if (i < topCut || (w.count > minCount && w.count >= lastTop)) return CLOUD_COLORS.top;
    const f = i / n;
    return f < 0.3 ? CLOUD_COLORS.high : f < 0.6 ? CLOUD_COLORS.mid : CLOUD_COLORS.low;
  });
}

/** Font size for a word: `max` for the most common, `min` for the least, in between by count. */
export function cloudFontSize(weight: number, max: number, min: number): number {
  return Math.max(1, Math.round(min + (max - min) * Math.min(1, Math.max(0, weight))));
}
