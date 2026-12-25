import "server-only";
import { cacheLife } from "next/cache";
import { lastGood } from "./last-good";

/**
 * For the "use cache" functions behind the public pages: reads, and sets how
 * long the result is kept: about a minute, or half that when the database
 * didn't answer and this is the last good data (see lib/last-good.ts).
 */
export async function publicRead<T>(key: string, read: () => Promise<T>): Promise<T> {
  const { value, fresh } = await lastGood(key, read);
  if (fresh) cacheLife("minutes");
  // expire: at least 5 minutes, or Next won't put it in a cached page.
  else cacheLife({ stale: 30, revalidate: 30, expire: 300 });
  return value;
}
