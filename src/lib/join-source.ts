// Where a new member came from: the label on the flyer or post they opened
// (?src=<label>), remembered in this tab only (sessionStorage, no cookie) until
// they finish signing up. Then the database adds one to that label's count for
// the week, and nothing about who. No runtime imports: the unit tests run this file.

const KEY = "join-source";

export function rememberJoinSource(label: string) {
  if (!label) return;
  try {
    sessionStorage.setItem(KEY, label);
  } catch {
    // Storage is blocked: the sign-up counts as "unknown".
  }
}

export function joinSource(): string {
  try {
    return sessionStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

/** public.join_source_counts, for officers. "other": sign-ups from labels with fewer than 3 each, which aren't named. */
export type JoinSources = { since: string | null; sources: { label: string; joined: number }[]; other: number };

/** The label the database gives sign-ups that came without one. */
export const UNKNOWN_SOURCE = "unknown";

/** The rows to show, "Other" last; `named` is false for the two that aren't a label. */
export function joinSourceRows(d: JoinSources): { name: string; joined: number; named: boolean }[] {
  const rows = d.sources.map((s) => (s.label === UNKNOWN_SOURCE ? { name: "Unknown (no label)", joined: s.joined, named: false } : { name: s.label, joined: s.joined, named: true }));
  if (d.other > 0) rows.push({ name: "Other (fewer than 3 each)", joined: d.other, named: false });
  return rows;
}

const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** When counting began, if that's after the range starts. `since` is a date like "2027-01-04". */
export function countingSince(since: string | null, from: Date | null): string | null {
  if (!since) return null;
  const start = new Date(`${since}T00:00:00Z`);
  return from && start.getTime() <= from.getTime() ? null : `Counting began the week of ${day.format(start)}.`;
}
