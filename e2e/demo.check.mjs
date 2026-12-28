#!/usr/bin/env node
// Checks the local demo (npm run test:demo): starts it, signs in with every
// button and opens every screen, in a browser that can reach nothing on this
// computer but the site itself (no database port). Like npm run demo, it erases the local database.
import { spawn } from "node:child_process";
import { networkInterfaces } from "node:os";
import { chromium, devices } from "@playwright/test";

const URL_ = "http://localhost:3300";
const problems = [];
const check = (ok, what) => {
  console.log(`${ok ? "✓" : "✖"} ${what}`);
  if (!ok) problems.push(what);
};

/** Whether it becomes true within 15 seconds. */
const until = async (test) => {
  for (let i = 0; i < 60; i++) {
    if (await test()) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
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
  check(!csp.includes("54321") && !csp.includes("supabase.co"), "pages may only talk to the site itself");
  const lan = Object.values(networkInterfaces()).flat().find((a) => a.family === "IPv4" && !a.internal)?.address;
  if (lan) check(!(await fetch(`http://${lan}:3300/demo`, { signal: AbortSignal.timeout(3000) }).then(() => true, () => false)), "other devices can't open it");
  const post = (body) => fetch(`${URL_}/demo/sign-in`, { method: "POST", redirect: "manual", body: new URLSearchParams(body) });
  check((await post({ who: "someone", next: "/" })).status === 400, "only the fake accounts can sign in");
  const away = (await post({ who: "member", next: "//evil.example" })).headers.get("location");
  check(away === "/", `never sends anyone to another site (${away})`);

  browser = await chromium.launch();
  const context = await browser.newContext({ ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } });
  const errors = [];
  const elsewhere = []; // requests to any other port on this computer: refused
  const seen = { rest: 0, auth: 0 }; // database requests answered through the site
  const frames = []; // what the live connections received
  const newPage = async (ctx) => {
    const other = (url) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.port !== "3300";
    await ctx.route(other, (route) => (elsewhere.push(route.request().url()), route.abort()));
    await ctx.routeWebSocket(other, (ws) => (elsewhere.push(ws.url()), ws.close()));
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (res) => {
      const api = /^http:\/\/localhost:3300\/supabase\/(rest|auth)\//.exec(res.url())?.[1];
      if (api && res.ok()) seen[api]++;
    });
    page.on("websocket", (ws) => {
      if (ws.url().startsWith("ws://localhost:3300/supabase/realtime/")) ws.on("framereceived", (f) => frames.push(String(f.payload)));
    });
    return page;
  };
  const page = await newPage(context);
  const open = async (button, page_ = page) => {
    const page = page_;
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
    const shown = await page.getByText(text).filter({ visible: true }).first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
    check(url.pathname === path && shown, `${button}: ${url.pathname}, "${text}"`);
  }
  // Signed out by the deleted account's button: no officer pages.
  await page.goto(`${URL_}/officer`);
  await page.waitForURL(/\/login/);
  check(true, "the deleted account can't reach the officer pages");

  await page.goto(`${URL_}/demo`);
  const shortcuts = await page.locator("section[aria-labelledby=screens] button").allTextContents();
  check(shortcuts.length === 10, `${shortcuts.length} shortcuts`);
  for (const s of shortcuts) {
    const url = await open(s.trim());
    check(url.pathname.startsWith("/officer") && !(await page.getByText("Officers only").count()), `${s.trim()}: ${url.pathname.replace(/[0-9a-f-]{36}/g, "…")}`);
  }

  // Live updates: a member leaves on their phone, and the officer's Teams tab hears it.
  await open("Teams (Officer)");
  const count = page.getByTestId("here-count");
  const before = await count.textContent();
  await until(() => frames.some((f) => f.includes("presence:") && f.includes('"ok"')));
  const phone = await newPage(await browser.newContext({ ...devices["iPhone 15"], defaultBrowserType: undefined }));
  // The open question, then the live poll, pop up over the page: close them.
  const notNow = phone.getByRole("button", { name: "Not now" });
  await phone.addLocatorHandler(notNow, () => notNow.click(), { noWaitAfter: true });
  // The demo's raffle winner is random: when it's this member, "You won!" pops up too.
  const gotIt = phone.getByRole("dialog", { name: "You won!" }).getByRole("button", { name: "Got it" });
  await phone.addLocatorHandler(gotIt, () => gotIt.click(), { noWaitAfter: true });
  await open("Member", phone);
  const from = frames.length;
  await phone.getByRole("button", { name: "I'm leaving" }).click();
  await phone.getByRole("dialog").getByRole("button", { name: "I'm leaving" }).click();
  await phone.getByRole("button", { name: "I'm back" }).waitFor();
  check(await until(() => frames.slice(from).some((f) => f.includes("presence:") && f.includes("changed"))), "live updates arrive through the site");
  check(await until(async () => (await count.textContent()) !== before), `the officer sees it: ${before} → ${await count.textContent()}`);
  const signIn = await phone.evaluate(() => fetch("/supabase/auth/v1/health").then((r) => r.status));
  check(seen.rest > 0 && signIn === 200, `database requests go through the site (${seen.rest} answered; sign-in service ${signIn})`);
  check(elsewhere.length === 0, `nothing asked for another port${elsewhere.length ? `: ${[...new Set(elsewhere)].join(", ")}` : ""}`);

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
