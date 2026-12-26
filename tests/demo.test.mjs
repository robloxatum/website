// The local demo and the test sign-in can only be on in the right place
// (src/lib/e2e.ts). e2e/prod-build.check.mjs checks the build itself. Run: npm test
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { DEMO_ACCOUNTS, demoEmail } from "../src/app/demo/accounts.ts";
import { demoEnabled, demoSupabase, e2eEnabled, isLocalUrl } from "../src/lib/e2e.ts";
import { seedDemo } from "../scripts/demo-seed.mjs";

const root = new URL("../", import.meta.url);
const good = { DEMO_MODE: "1", NODE_ENV: "development", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" };

describe("the local demo", () => {
  it("is on only in next dev, with a database on this computer", () => {
    assert.equal(demoEnabled(good), true);
    for (const [name, change] of Object.entries({
      "not asked for": { DEMO_MODE: undefined },
      "asked for in other words": { DEMO_MODE: "true" },
      "production mode": { NODE_ENV: "production" },
      "no mode": { NODE_ENV: undefined },
      Vercel: { VERCEL: "1" },
      "a hosted database": { NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co" },
      "no database": { NEXT_PUBLIC_SUPABASE_URL: "" },
    })) assert.equal(demoEnabled({ ...good, ...change }), false, name);
  });
  it("and the end-to-end tests' sign-in don't turn each other on", () => {
    assert.equal(e2eEnabled(good), false);
    assert.equal(demoEnabled({ ...good, DEMO_MODE: undefined, E2E_TEST_AUTH: "1" }), false);
  });
  it("puts the database on the site's own address in the demo only, and only one on this computer", () => {
    const demo = { ...good, NEXT_PUBLIC_SUPABASE_URL: "http://localhost:3300/supabase", DEMO_SUPABASE_URL: "http://127.0.0.1:54321" };
    assert.equal(demoSupabase(demo), "http://127.0.0.1:54321");
    for (const change of [{ DEMO_MODE: undefined }, { NODE_ENV: "production" }, { VERCEL: "1" }, { NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co" }, { DEMO_SUPABASE_URL: undefined }, { DEMO_SUPABASE_URL: "https://example.supabase.co" }])
      assert.equal(demoSupabase({ ...demo, ...change }), null, JSON.stringify(change));
  });
  it("local means this computer, not something that looks like it", () => {
    for (const url of ["http://localhost:54321", "http://127.0.0.1:54321", "http://[::1]:54321"]) assert.equal(isLocalUrl(url), true, url);
    for (const url of ["https://localhost.example.com", "https://127.0.0.1.example.com", "https://localhost@example.com", "http://192.168.1.5:54321", "file:///localhost", "localhost", null])
      assert.equal(isLocalUrl(url), false, String(url));
  });
  it("won't add fake data to any other database", async () => {
    await assert.rejects(seedDemo({ apiUrl: "https://example.supabase.co", publishableKey: "x", serviceRoleKey: "x", password: "x" }), /Refusing/);
  });
  it("its pages exist only as .demo files, which normal builds skip, and check again themselves", () => {
    const dir = new URL("src/app/demo/", root);
    const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f));
    assert.deepEqual(files.sort(), ["accounts.ts", "page.demo.tsx", "sign-in/route.demo.ts"]);
    for (const f of files.filter((f) => f.includes(".demo."))) assert.match(readFileSync(new URL(f, dir), "utf8"), /if \(!demoEnabled\(\)/, f);
    assert.equal(existsSync(new URL("src/app/demo/page.tsx", root)), false);
  });
  it("uses made-up addresses (a real uniqname has no hyphen)", () => {
    for (const who of Object.keys(DEMO_ACCOUNTS)) assert.match(demoEmail(who), /^demo-[a-z]+@umich\.edu$/);
  });
});
