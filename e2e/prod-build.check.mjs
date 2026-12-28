#!/usr/bin/env node
// Proves a normal production build has no test sign-in and no demo (npm run demo):
//   - their routes aren't in the build's route manifests,
//   - no server or browser file mentions them,
//   - the running server answers 404,
//   - and a production build refuses to start in demo mode at all.
// Built against the local Supabase, never the real project. Run by scripts/e2e.mjs
// after the Playwright tests, and in CI: npm run test:prod-build

import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { startLocalSupabase } from "../scripts/local-supabase.mjs";

const ROUTES = ["/auth/test-sign-in?email=a@umich.edu", "/demo", "/demo/sign-in", "/supabase/auth/v1/health", "/test-crash"];
/** Text that only the test sign-in and the demo contain. */
const MARKS = ["test-sign-in", "test-crash", "/demo/sign-in", "app/demo/", "DEMO_PASSWORD", "DEMO_SHORTCUTS", "DEMO_SUPABASE_URL", '"/supabase/"', "demo-owner", "Olive Owner"];
const local = startLocalSupabase();
const env = {
  ...process.env,
  NEXT_PUBLIC_SUPABASE_URL: local.apiUrl,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: local.publishableKey,
  NEXT_TELEMETRY_DISABLED: "1",
};
delete env.E2E_TEST_AUTH;
delete env.E2E_TEST_PASSWORD;
for (const name of Object.keys(env)) if (name.startsWith("DEMO_")) delete env[name];

const fail = (msg) => {
  console.error(`✖ ${msg}`);
  process.exit(1);
};

// Demo mode is for `next dev` with a local database: a build must refuse, even then.
for (const url of ["http://127.0.0.1:54321", "https://example.supabase.co"]) {
  const r = spawnSync("npx", ["next", "build"], { encoding: "utf8", env: { ...env, DEMO_MODE: "1", NEXT_PUBLIC_SUPABASE_URL: url } });
  if (r.status === 0 || !`${r.stdout}${r.stderr}`.includes("Refusing to run")) fail(`a production build with DEMO_MODE=1 and ${url} wasn't refused`);
}

const build = spawnSync("npx", ["next", "build"], { stdio: "inherit", env });
if (build.status !== 0) fail("production build failed");

const manifests = ["app-paths-manifest.json", "app-path-routes-manifest.json"]
  .map((f) => join(".next/server", f))
  .concat(".next/routes-manifest.json")
  .filter((f) => {
    try {
      return statSync(f).isFile();
    } catch {
      return false;
    }
  });
for (const f of manifests) {
  const text = readFileSync(f, "utf8");
  for (const route of ["test-sign-in", "test-crash", "/demo", "/supabase"]) if (text.includes(route)) fail(`${f} lists ${route}`);
}

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else yield p;
  }
}
for (const f of [...files(".next/server"), ...files(".next/static")]) {
  if (!/\.(js|json|html|rsc|meta|body)$/.test(f)) continue;
  const text = readFileSync(f, "utf8");
  for (const mark of MARKS) if (text.includes(mark)) fail(`${f} mentions ${mark}`);
}

// Served the way production runs: no E2E variables. (Setting E2E_TEST_AUTH here
// would make next.config.ts point `next start` at the .next-e2e build instead.)
const failed = []; // reported once the server has stopped
const port = 3201;
const server = spawn("npx", ["next", "start", "-p", String(port)], { env, stdio: "ignore", detached: true });
try {
  const answer = async (path, init) => {
    let status = 0;
    for (let i = 0; i < 60 && !status; i++) {
      try {
        status = (await fetch(`http://localhost:${port}${path}`, { redirect: "manual", ...init })).status;
      } catch {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    return status;
  };
  const demoForm = { method: "POST", body: new URLSearchParams({ who: "owner", next: "/officer" }) };
  for (const [path, init] of [...ROUTES.map((r) => [r]), ["/demo/sign-in", demoForm]]) {
    const status = await answer(path, init);
    if (status !== 404) failed.push(`${init?.method ?? "GET"} ${path} answered ${status || "nothing"} on a production build (expected 404)`);
  }
} finally {
  // The whole group: killing npx alone leaves next-server running on the port.
  try {
    process.kill(-server.pid, "SIGTERM");
  } catch {}
}

if (failed.length) fail(failed.join("\n"));
console.log(`✔ Production build has no test sign-in or demo (${manifests.length} manifests and every built file checked; their pages are 404s; demo mode can't be built).`);
