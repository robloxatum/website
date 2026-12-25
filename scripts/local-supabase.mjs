// The local (Docker) Supabase, for the end-to-end tests and the demo. Both
// refuse to go on if it isn't on this machine.
import { spawnSync } from "node:child_process";
import { isLocalUrl } from "../src/lib/e2e.ts";

const EXCLUDE = "studio,imgproxy,edge-runtime,logflare,vector,supavisor,mailpit,postgres-meta";

export function run(cmd, cmdArgs, opts = {}) {
  const r = spawnSync(cmd, cmdArgs, { stdio: "inherit", ...opts });
  if (r.status !== 0) {
    console.error(`\n✖ ${cmd} ${cmdArgs.join(" ")} failed (exit ${r.status})`);
    process.exit(r.status ?? 1);
  }
  return r;
}

function localStatus() {
  const r = spawnSync("npx", ["supabase", "status", "-o", "json"], { encoding: "utf8" });
  if (r.status !== 0) return null;
  try {
    return JSON.parse(r.stdout.slice(r.stdout.indexOf("{")));
  } catch {
    return null;
  }
}

/** Its addresses and keys, starting it first if needed. */
export function startLocalSupabase() {
  let status = localStatus();
  if (!status?.API_URL) {
    console.log("Starting local Supabase (Docker)…");
    run("npx", ["supabase", "start", "-x", EXCLUDE]);
    status = localStatus();
  }
  if (!status?.API_URL) {
    console.error("✖ Couldn't read local Supabase status. Is Docker running? (colima start)");
    process.exit(1);
  }
  // The one rule that matters: never anything but this machine.
  if (!isLocalUrl(status.API_URL) || !isLocalUrl(status.DB_URL.replace(/^postgres(ql)?:/, "http:"))) {
    console.error(`✖ Refusing to run: Supabase isn't local (API ${status.API_URL}).`);
    process.exit(1);
  }
  return {
    apiUrl: status.API_URL,
    dbUrl: status.DB_URL,
    publishableKey: status.PUBLISHABLE_KEY ?? status.ANON_KEY,
    secretKey: status.SECRET_KEY ?? status.SERVICE_ROLE_KEY,
    serviceRoleKey: status.SERVICE_ROLE_KEY,
  };
}

/** Empties it and applies every migration. */
export function resetLocalDatabase() {
  console.log("Resetting the local test database…");
  // --local: the Docker database, never a linked project.
  run("npx", ["supabase", "db", "reset", "--local", "--no-seed"]);
}
