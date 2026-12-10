import { cloudOrder, wordCloud } from "@/lib/word-cloud";

/**
 * Words from the answers an officer tapped Show (never the rest), sized by how
 * many answers use them. For projector views: the answers view and the live
 * presenter. Plain text only.
 */
export function WordCloud({ texts, empty = "Words from the answers you show appear here." }: { texts: string[]; empty?: string }) {
  const words = cloudOrder(wordCloud(texts));
  if (words.length === 0) {
    return <p className="mt-6 text-center text-lg text-fg-2 sm:mt-10 sm:text-3xl">{empty}</p>;
  }
  return (
    <ul
      className="flex min-h-full flex-wrap content-center items-center justify-center gap-x-4 gap-y-1 py-2 sm:gap-x-8 sm:gap-y-3"
      aria-label="Word cloud"
      data-testid="word-cloud"
    >
      {words.map((w) => (
        <li
          key={w.word}
          data-count={w.count}
          title={`${w.word}: ${w.count}`}
          className={`font-display leading-tight font-extrabold break-all motion-safe:animate-pop ${w.weight >= 0.75 ? "text-maize" : w.weight >= 0.35 ? "text-fg" : "text-fg-2"}`}
          // 1rem → 2.75rem on phones, 1.5rem → 6rem on big screens.
          style={{ fontSize: `clamp(${1 + w.weight * 1.75}rem, ${1.6 + w.weight * 5}vmin, ${1.5 + w.weight * 4.5}rem)` }}
        >
          {w.word}
        </li>
      ))}
    </ul>
  );
}
