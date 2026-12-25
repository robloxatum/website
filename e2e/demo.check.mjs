#!/usr/bin/env node
// Checks the local demo (npm run test:demo): starts it, signs in with every
// button and opens every screen. Like npm run demo, it erases the local database.
import { spawn } from "node:child_process";
import { networkInterfaces } from "node:os";
import { chromium, devices } from "@playwright/test";

const URL_ = "http://localhost:3300";
const problems = [];
const check = (ok, what) => {
  console.log(`${ok ? "✓" : "✖"} ${what}`);
  if (!ok) problems.push(what);
};

const demo = spawn("npm", ["run", "demo"], { stdio: ["ignore", "pipe", "pipe"], detached: true });
let log = "";
for (const s of [demo.stdout, demo.stderr]) s.on("data", (d) => (log += d));
let browser;
try {
  let up = false;
  for (let i = 0; i < 180 && !up && demo.exitCode === null; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    up = await fetch(`${URL_}/demo`).then((r) => r.ok, () => false);
  }
  if (!up) throw new Error(`The demo didn't start:\n${log.slice(-2000)}`);

  const csp = (await fetch(`${URL_}/demo`)).headers.get("content-security-policy") ?? "";
  check(csp.includes("http://127.0.0.1:54321") && !csp.includes("supabase.co"), "talks only to the local database");
  const lan = Object.values(networkInterfaces()).flat().find((a) => a.family === "IPv4" && !a.internal)?.address;
  if (lan) check(!(await fetch(`http://${lan}:3300/demo`, { signal: AbortSignal.timeout(3000) }).then(() => true, () => false)), "other devices can't open it");
  const post = (body) => fetch(`${URL_}/demo/sign-in`, { method: "POST", redirect: "manual", body: new URLSearchParams(body) });
  check((await post({ who: "someone", next: "/" })).status === 400, "only the fake accounts can sign in");
  const away = (await post({ who: "member", next: "//evil.example" })).headers.get("location");
  check(away === "/", `never sends anyone to another site (${away})`);

  browser = await chromium.launch();
  const context = await browser.newContext({ ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const open = async (button) => {
    await page.goto(`${URL_}/demo`);
    await page.getByRole("button", { name: button, exact: true }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/demo"));
    await page.getByRole("heading", { level: 1 }).first().waitFor();
    return new URL(page.url());
  };
  for (const [button, path, text] of [
    ["Owner", "/officer", "Officer portal"],
    ["Officer", "/officer", "Officer portal"],
    ["Director", "/officer", "Officer portal"],
    ["Committee", "/profile", "Hey Cam!"],
    ["Member", "/play", "Demo Game Night"],
    ["Deleted account", "/login", "This account was deleted"],
  ]) {
    const url = await open(button);
    const seen = await page.getByText(text).filter({ visible: true }).first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
    check(url.pathname === path && seen, `${button}: ${url.pathname}, "${text}"`);
  }
  // Signed out by the deleted account's button: no officer pages.
  await page.goto(`${URL_}/officer`);
  await page.waitForURL(/\/login/);
  check(true, "the deleted account can't reach the officer pages");

  await page.goto(`${URL_}/demo`);
  const shortcuts = await page.locator("section[aria-labelledby=screens] button").allTextContents();
  check(shortcuts.length === 9, `${shortcuts.length} shortcuts`);
  for (const s of shortcuts) {
    const url = await open(s.trim());
    check(url.pathname.startsWith("/officer") && !(await page.getByText("Officers only").count()), `${s.trim()}: ${url.pathname.replace(/[0-9a-f-]{36}/g, "…")}`);
  }
  check(errors.length === 0, `no errors in the browser${errors.length ? `: ${errors.join("; ")}` : ""}`);
} catch (err) {
  problems.push(err.message);
  console.error(`✖ ${err.message}`);
} finally {
  await browser?.close();
  // The whole group: npm, the script and next dev.
  try {
    process.kill(-demo.pid, "SIGTERM");
  } catch {}
}
process.exit(problems.length ? 1 : 0);
