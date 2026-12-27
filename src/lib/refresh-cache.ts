import "server-only";
import { revalidatePath, revalidateTag, updateTag } from "next/cache";
import { after } from "next/server";
import { isUuid } from "./events";
import { SITE_CONTENT_TAG } from "./site-content-data";

/** Longer than a page's database reads can take (lib/supabase/public.ts), so any refresh that began before the save has finished. */
const SETTLE_MS = 5000;
/** The waits before each try at asking the site itself. */
const RETRY_MS = [0, 1000, 4000, 15_000];

const TAGS = ["events", "announcement", SITE_CONTENT_TAG];
type Refresh = { tag: string; path?: string };

/** Only what a save asks for: a known tag, and at most one event's page. */
export function isRefreshable(value: unknown): value is Refresh {
  if (typeof value !== "object" || value === null) return false;
  const { tag, path } = value as Record<string, unknown>;
  if (typeof tag !== "string" || !TAGS.includes(tag)) return false;
  return path === undefined || (typeof path === "string" && path.startsWith("/events/") && isUuid(path.slice("/events/".length)));
}

/** Throws the public pages' copies away, now. Not while a page renders: Next refuses that. */
export function refreshNow({ tag, path }: Refresh) {
  revalidateTag(tag, { expire: 0 });
  if (path) revalidatePath(path);
}

/**
 * After a save (in a Server Action): the public pages showing this data are
 * out of date. The next visitor gets fresh ones.
 *
 * Then again a few seconds later. A page that was already being refreshed at
 * the moment of the save has read the old data, but Next stamps it with the
 * time it finished, after the save, so it would count as fresh and stay up for
 * a minute or more. The second pass throws that copy away.
 *
 * If the officer left the page before the save had answered, Next refuses that
 * second pass, however often it's tried: it marks the request as over when they
 * go, then as rendering when the save finishes, and it stays that way. So the
 * site then asks itself in a new request (api/refresh), a few times if needed.
 * e2e/events-cache.spec.ts reproduces both.
 */
export function refreshPublicPages(tag: string, path?: string) {
  updateTag(tag);
  if (path) revalidatePath(path);
  // Runs once the officer has their answer; it doesn't slow the save down.
  after(async () => {
    await sleep(SETTLE_MS);
    try {
      refreshNow({ tag, path });
    } catch {
      await refreshInNewRequest({ tag, path });
    }
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function refreshInNewRequest(what: Refresh) {
  const site = process.env.NEXT_PUBLIC_SITE_URL;
  const secret = process.env.CRON_SECRET;
  if (!site || !secret) {
    console.error("Second refresh skipped: NEXT_PUBLIC_SITE_URL and CRON_SECRET must both be set");
    return;
  }
  let problem = "";
  for (const wait of RETRY_MS) {
    await sleep(wait);
    try {
      const res = await fetch(new URL("/api/refresh", site), {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
        body: JSON.stringify(what),
        cache: "no-store",
        redirect: "error", // never pass the secret on
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return;
      problem = `status ${res.status}`;
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
    }
  }
  console.error(`Second refresh of "${what.tag}" failed:`, problem);
}
