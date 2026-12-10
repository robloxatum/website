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
