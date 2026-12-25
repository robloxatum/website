/**
 * Reads for the cached public pages that don't turn a database hiccup into an
 * empty page. No imports, so tests/last-good.test.mjs can run it.
 */

/** What this server last read successfully. Oldest out first, so event pages can't fill the memory. */
const kept = new Map<string, unknown>();
const MAX_KEPT = 300;
const RETRY_MS = 300;

/**
 * `read` must throw when it fails. Then, in order: one more try; the last good
 * result this server has (`fresh: false`: check again soon); and if there is
 * none, the error. That makes Next keep the page it already has, and stops a
 * build, so the live site stays as it is rather than going out with empty lists.
 */
export async function lastGood<T>(key: string, read: () => Promise<T>): Promise<{ value: T; fresh: boolean }> {
  let failure: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    try {
      const value = await read();
      kept.delete(key);
      kept.set(key, value);
      if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
      return { value, fresh: true };
    } catch (error) {
      failure = error;
    }
  }
  console.error(`Failed to load ${key}:`, failure instanceof Error ? failure.message : failure);
  if (kept.has(key)) return { value: kept.get(key) as T, fresh: false };
  throw failure;
}

/** The rows of a Supabase answer; throws its error. */
export function rows<T>({ data, error }: { data: unknown; error: { message: string } | null }): T {
  if (error) throw new Error(error.message);
  return data as T;
}
