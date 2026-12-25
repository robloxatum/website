import "server-only";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { supabaseKey, supabaseUrl } from "./env";

/**
 * Cookie-free client for public data (events) inside "use cache" functions.
 * It runs as the anon role, so it can only read what RLS allows anonymous visitors.
 *
 * A page is waiting, so each request gets 2 seconds and one go: lastGood()
 * tries twice, and both must be over before the second refresh after a save
 * (SETTLE_MS in lib/refresh-cache.ts). `patient` is for reads no page waits for.
 */
const PAGE_READ_MS = 2000;

export function createPublicClient({ patient = false } = {}) {
  return createSupabaseClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    // Its own retries take 7 seconds when the database is down.
    db: { retry: patient },
    // Never let Next's fetch cache keep these responses: it has no tags (so an
    // officer's edit can't clear it), lasts 15 minutes and survives into the
    // next build. "use cache" + cacheTag("events") is the only cache we want.
    global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store", ...(patient ? {} : { signal: AbortSignal.timeout(PAGE_READ_MS) }) }) },
  });
}
