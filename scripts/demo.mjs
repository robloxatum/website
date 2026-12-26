#!/usr/bin/env node
// The site with fake data, on this computer only: npm run demo
//
//   1. Local Supabase only (Docker); refuses anything that isn't on this machine.
//   2. Resets the local database (erasing what was in it) and adds the fake data.
//   3. Starts `next dev` on http://localhost:3300 with the sign-in page at /demo.
//
// The local database is shared with npm run test:e2e: don't run both at once.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { seedDemo } from "./demo-seed.mjs";
import { resetLocalDatabase, startLocalSupabase } from "./local-supabase.mjs";

const PORT = 3300;

const busy = (port) =>
  new Promise((resolve) => {
    const s = connect(port, "127.0.0.1");
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });
if (await busy(PORT)) {
  console.error(`✖ Port ${PORT} is in use. Is the demo already running? http://localhost:${PORT}/demo`);
  process.exit(1);
}
if (await busy(3200)) {
  console.error("✖ The end-to-end tests are running (port 3200), and they use the same local database. Try again after.");
  process.exit(1);
}

const local = startLocalSupabase();
resetLocalDatabase();
const password = randomBytes(18).toString("base64url");
console.log("Adding fake people and events…");
const shortcuts = await seedDemo({ ...local, password });

// Next also reads .env files, and .env.local holds the REAL project. Anything
// already set here wins, so every name in those files is blanked, then the
// local values are set.
const fromFiles = {};
for (const f of readdirSync(".").filter((f) => f.startsWith(".env") && f !== ".env.example")) {
  for (const m of readFileSync(f, "utf8").matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/gm)) fromFiles[m[1]] = "";
}
const env = {
  ...process.env,
  ...fromFiles,
  // Through the site itself (next.config.ts), so a browser that blocks other ports works too.
  NEXT_PUBLIC_SUPABASE_URL: `http://localhost:${PORT}/supabase`,
  DEMO_SUPABASE_URL: local.apiUrl,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: local.publishableKey,
  NEXT_PUBLIC_SITE_URL: `http://localhost:${PORT}`,
  SUPABASE_SECRET_KEY: local.secretKey, // the local database's own
  // No push notifications or scheduled jobs.
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: "",
  VAPID_PRIVATE_KEY: "",
  VAPID_SUBJECT: "",
  CRON_SECRET: "",
  E2E_TEST_AUTH: "",
  DEMO_MODE: "1",
  DEMO_PASSWORD: password,
  DEMO_SHORTCUTS: JSON.stringify(shortcuts),
  NEXT_TELEMETRY_DISABLED: "1",
};
delete env.VERCEL;
delete env.NODE_ENV; // next dev sets it

// 127.0.0.1: other devices on the network can't open it.
const server = spawn("npx", ["next", "dev", "-H", "127.0.0.1", "-p", String(PORT)], { stdio: "inherit", env });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => server.kill(sig));
server.on("exit", (code) => process.exit(code ?? 0));
console.log(`\n✔ Demo: http://localhost:${PORT}/demo  (Ctrl+C to stop)\n`);
