// End-to-end test mode (npm run test:e2e). Only ever on when ALL of these hold:
//  - E2E_TEST_AUTH=1 (set by scripts/e2e.mjs, never on Vercel),
//  - the Supabase URL is on this machine (a local test database),
//  - not running on Vercel.
// next.config.ts refuses to build with E2E_TEST_AUTH=1 otherwise, and the
// test-only routes (*.e2e.ts) are only compiled into E2E builds at all.
// No runtime imports: the unit tests run this file directly with Node.

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function isLocalUrl(url: string | undefined | null): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") && LOCAL_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

export function e2eEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env["E2E_TEST_AUTH"] === "1" && !env["VERCEL"] && isLocalUrl(env["NEXT_PUBLIC_SUPABASE_URL"]);
}

/**
 * The local demo (npm run demo): pick a fake account at /demo. Only when ALL of
 * these hold: DEMO_MODE=1 (set by scripts/demo.mjs only), `next dev` (so never
 * a production build), a database on this machine, and not Vercel. The demo's
 * routes (*.demo.ts, *.demo.tsx) aren't compiled into any other build at all.
 */
export function demoEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env["DEMO_MODE"] === "1" && env["NODE_ENV"] === "development" && !env["VERCEL"] && isLocalUrl(env["NEXT_PUBLIC_SUPABASE_URL"]);
}

/**
 * Where the demo's /supabase/* goes: the database on this machine. In the demo
 * the browser only ever talks to the site itself, so it also works in a browser
 * that blocks other ports. Null (no such path) everywhere else.
 */
export function demoSupabase(env: Record<string, string | undefined> = process.env): string | null {
  const url = env["DEMO_SUPABASE_URL"];
  return demoEnabled(env) && url && isLocalUrl(url) ? url.replace(/\/$/, "") : null;
}
