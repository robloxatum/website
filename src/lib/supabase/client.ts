import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { authCookieOptions } from "./cookie-options";
import { supabaseKey, supabaseUrl } from "./env";
import { reconnectAfterMs } from "./reconnect";

let client: SupabaseClient | undefined;

/** Supabase client for Client Components (one shared instance per tab). */
export function createClient(): SupabaseClient {
  client ??= createBrowserClient(supabaseUrl, supabaseKey, { cookieOptions: authCookieOptions(), realtime: { reconnectAfterMs: (tries) => reconnectAfterMs(tries) } });
  return client;
}
