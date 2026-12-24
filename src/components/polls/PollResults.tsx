import { Check, Star } from "lucide-react";
import { ratingAverage, resultBars, resultsNote, voterCount, type PollKind, type PollResultRow, type PollStatus } from "@/lib/live-polls";

/** The leader's bar. */
export const LEADER = "#F2C40F";
/** Everyone else's bar (3:1+ against the card surface). */
export const OTHER = "#4F8FD6";

/**
 * A poll's results, officers only (the projector and the officer page): a
 * horizontal bar per option in the original order, with the count and share
 * of voters. The leader is maize, the rest blue; bars grow as votes arrive.
 * Rating: the average first. Quiz: once `revealed`, the correct option is
 * green with a check. COUNTS ONLY: nothing here knows who voted. While the
 * database holds the counts back (voting is open, or too few voters), the
 * options show with no counts, and a line saying why.
 */
export function PollResults({
  kind,
  rows,
  status,
  live,
  revealed = false,
  showCorrect = false,
  big = false,
}: {
  kind: PollKind;
  rows: PollResultRow[];
  status: PollStatus;
  /** Results show while people vote. */
  live: boolean;
  /** Quiz: the answer is revealed (green bar, check). */
  revealed?: boolean;
  /** Quiz, officer page: mark the correct option even before the reveal (officers set it). */
  showCorrect?: boolean;
  /** Projector sizes. */
  big?: boolean;
}) {
  const { bars, voters } = resultBars(rows);
  const note = resultsNote(rows, { status, live_results: live, revealed });
  const average = kind === "rating" ? ratingAverage(rows) : null;

  return (
    <div className={big ? "space-y-3 sm:space-y-5" : "space-y-3"}>
      {kind === "rating" && !note && (
        <p className={`flex items-center gap-2 font-display font-extrabold text-fg ${big ? "text-3xl sm:text-6xl" : "text-2xl"}`} data-testid="rating-average">
          <Star aria-hidden="true" className={`fill-current text-maize ${big ? "size-8 sm:size-14" : "size-6"}`} />
          {average === null ? "No ratings yet" : <span>{average.toFixed(1)} <span className={`font-sans font-semibold text-fg-2 ${big ? "text-lg sm:text-3xl" : "text-base"}`}>average</span></span>}
        </p>
      )}
      <ul className={big ? "space-y-2 sm:space-y-4" : "space-y-2.5"} aria-label={note ? "Options" : "Results"}>
        {bars.map((b) => {
          const correct = b.is_correct && (revealed || showCorrect);
          const green = b.is_correct && revealed;
          const color = green ? "var(--color-ok)" : b.leader ? LEADER : OTHER;
          return (
            <li key={b.option_id} data-leader={(!note && b.leader) || undefined} data-correct={green || undefined}>
              <div className={`flex items-baseline justify-between gap-3 ${big ? "text-lg sm:text-3xl" : "text-sm"}`}>
                <span className={`flex min-w-0 items-center gap-1.5 break-words ${green ? "font-bold text-ok" : "font-semibold text-fg"}`}>
                  {kind === "rating" ? (
                    <span role="img" aria-label={b.option_text} className="inline-flex text-maize">
                      {Array.from({ length: b.option_position }, (_, i) => (
                        <Star key={i} aria-hidden="true" className={`fill-current ${big ? "size-5 sm:size-8" : "size-4"}`} />
                      ))}
                    </span>
                  ) : (
                    <span className="min-w-0">{b.option_text}</span>
                  )}
                  {correct && (
                    <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-bold ${green ? "bg-ok/15 text-ok" : "bg-white/[0.06] text-fg-2"} ${big ? "text-sm sm:text-xl" : "text-xs"}`}>
                      <Check aria-hidden="true" className={big ? "size-4 sm:size-6" : "size-3.5"} />
                      {green ? "Correct" : "Correct answer"}
                    </span>
                  )}
                </span>
                {!note && (
                  <span className="shrink-0 text-fg-2 tabular-nums">
                    <span className="font-bold text-fg">{b.votes}</span> · {b.percent}%
                  </span>
                )}
              </div>
              {!note && (
                <div aria-hidden="true" className={`mt-1 overflow-hidden rounded-full bg-white/[0.06] ${big ? "h-4 sm:h-7" : "h-3"}`}>
                  <div
                    className="h-full rounded-full transition-[width,background-color] duration-700 ease-out motion-reduce:transition-none"
                    style={{ width: `${b.percent}%`, minWidth: b.votes > 0 ? "0.5rem" : undefined, backgroundColor: color }}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <p className={`text-fg-2 ${big ? "text-base sm:text-2xl" : "text-sm"}`}>
        <span className="font-semibold text-fg tabular-nums" data-testid="voter-count">
          {voterCount(voters)}
        </span>
        {note && ` · ${note}`}
        {kind === "multiple" && !note && " · Percentages are of voters, so they can add up to more than 100%."}
      </p>
    </div>
  );
}
