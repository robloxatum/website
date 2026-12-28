#!/usr/bin/env node
// End-to-end tests: npm run test:e2e [-- <playwright args>]
//
//   1. Local Supabase only (Docker, via the Supabase CLI). Refuses to run if the
//      database or API isn't on this machine, so the tests can never touch the
//      production project.
//   2. Resets the local database (real migrations + RLS) for a clean run.
//   3. Builds an E2E production build into .next-e2e (with the test sign-in route).
//   4. Runs Playwright against `next start` on http://localhost:3200.
//   5. Builds a NORMAL production build and proves it has no test sign-in route.
//
// Push notifications use throwaway VAPID keys made for the build (kept next to
// it, since the public key is built in) and a local mock push service.
//
// Flags: --no-reset (keep the data), --no-build (reuse .next-e2e),
//        --no-prod-check (skip step 5). Anything else goes to Playwright.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { generateVAPIDKeys } from "web-push";
import { resetLocalDatabase, run, startLocalSupabase } from "./local-supabase.mjs";

const args = process.argv.slice(2);
const flag = (f) => {
  const i = args.indexOf(f);
  if (i >= 0) args.splice(i, 1);
  return i >= 0;
};
const noReset = flag("--no-reset");
const noBuild = flag("--no-build");
const noProdCheck = flag("--no-prod-check");

const { apiUrl, dbUrl, publishableKey, secretKey, serviceRoleKey } = startLocalSupabase();
if (!noReset) resetLocalDatabase();

// The VAPID public key is compiled into the build, so a reused build keeps its keys.
const VAPID_FILE = ".next-e2e/e2e-vapid.json";
const rebuild = !noBuild || !existsSync(".next-e2e/BUILD_ID") || !existsSync(VAPID_FILE);
const vapid = rebuild ? generateVAPIDKeys() : JSON.parse(readFileSync(VAPID_FILE, "utf8"));

const env = {
  ...process.env,
  NEXT_PUBLIC_SUPABASE_URL: apiUrl,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publishableKey,
  NEXT_PUBLIC_SITE_URL: "http://localhost:3200",
  E2E_TEST_AUTH: "1",
  // Fresh each run: the password every seeded test user signs in with.
  E2E_TEST_PASSWORD: process.env.E2E_TEST_PASSWORD ?? randomBytes(18).toString("base64url"),
  E2E_ROBLOX_API: "http://127.0.0.1:3299",
  // Push messages go to this local mock instead of the real push services (E2E builds only).
  E2E_PUSH_SERVICE: "http://127.0.0.1:3298",
  // And the error alerts' emails to this one.
  E2E_EMAIL_SERVICE: "http://127.0.0.1:3297",
  RESEND_API_KEY: "e2e-not-a-key",
  ERROR_ALERT_EMAIL: "alerts@example.invalid",
  // For the tests only (seeding); the app never reads it.
  E2E_SERVICE_ROLE_KEY: serviceRoleKey,
  E2E_DB_URL: dbUrl,
  // Push notifications: the app reads these (the secret key only in lib/push/send.ts).
  SUPABASE_SECRET_KEY: secretKey,
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  VAPID_SUBJECT: "mailto:push-e2e@example.invalid",
  CRON_SECRET: randomBytes(18).toString("base64url"),
  NEXT_TELEMETRY_DISABLED: "1",
};
delete env.VERCEL;

if (rebuild) {
  console.log("Building the E2E production build (.next-e2e)…");
  run("npx", ["next", "build"], { env });
  writeFileSync(VAPID_FILE, JSON.stringify(vapid));
}

const pw = spawnSync("npx", ["playwright", "test", ...args], { stdio: "inherit", env });

let prodOk = true;
if (!noProdCheck && args.length === 0) {
  console.log("\nChecking that a normal production build has no test sign-in…");
  const r = spawnSync("npm", ["run", "test:prod-build"], { stdio: "inherit" });
  prodOk = r.status === 0;
}

process.exit(pw.status === 0 && prodOk ? 0 : 1);
