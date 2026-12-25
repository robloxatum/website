import "server-only";
import { revalidatePath, revalidateTag, updateTag } from "next/cache";
import { after } from "next/server";

/** Longer than a page's database reads can take (lib/supabase/public.ts), so any refresh that began before the save has finished. */
const SETTLE_MS = 5000;

/**
 * After a save (in a Server Action): the public pages showing this data are
 * out of date. The next visitor gets fresh ones.
 *
 * Then again a few seconds later. A page that was already being refreshed at
 * the moment of the save has read the old data, but Next stamps it with the
 * time it finished, after the save, so it would count as fresh and stay up for
 * a minute or more. The second pass throws that copy away.
 * e2e/events-cache.spec.ts reproduces it.
 */
export function refreshPublicPages(tag: string, path?: string) {
  updateTag(tag);
  if (path) revalidatePath(path);
  // Runs once the officer has their answer; it doesn't slow the save down.
  after(async () => {
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    revalidateTag(tag, { expire: 0 });
    if (path) revalidatePath(path);
  });
}
