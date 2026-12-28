// Error alerts: a crash on the server or in a browser emails the club once,
// and the open report address can't be abused. e2e/mock-email.mjs stands in for
// Resend; /test-crash exists in E2E builds only.
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "./support/fixtures";

const MAIL = "http://127.0.0.1:3297/received";
type Sent = { headers: Record<string, string>; email: Record<string, unknown> & { to: string[]; subject: string; text: string } };

function sql(query: string): string {
  const r = spawnSync("docker", ["exec", "-i", "supabase_db_website", "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-qAt"], { input: query, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}
const emails = async () => (await (await fetch(MAIL)).json()) as Sent[];

/** These pages crash on purpose: the browser's console may say so, and nothing else. */
const onlyTheCrash = (errors: string[], crash: RegExp) => {
  expect(errors.filter((e) => !crash.test(e))).toEqual([]);
  errors.length = 0;
};

test.beforeEach(async () => {
  sql("delete from private.site_errors; delete from private.browser_report_counts;");
  await fetch(MAIL, { method: "DELETE" });
});

test("a page that crashes on the server: one email, to the alert address only", async ({ page, pageErrors }, info) => {
  const crash = "/test-crash?server=" + encodeURIComponent("Row 7 for ann@umich.edu broke at https://evil.example/x?token=SECRET");
  await page.goto(crash);
  await expect(page.getByRole("heading", { name: "Oof. Something broke." })).toBeVisible();
  await expect.poll(async () => (await emails()).length).toBe(1);
  const [{ email }] = await emails();
  expect(Object.keys(email).sort()).toEqual(["from", "subject", "text", "to"]);
  expect(email.to).toEqual(["alerts@example.invalid"]);
  expect(email.subject).toBe("Roblox at UM site: new error on the server");
  expect(email.text).toContain("Error: Row 7 for [email] broke at https[:]//evil[.]example/x");
  expect(email.text).toContain("Page: /test-crash\n");
  const code = (await page.getByText(/^Error code: /).innerText()).replace("Error code: ", "");
  expect(code).toMatch(/^\d{6,}$/);
  expect(email.text).toContain(`Error code shown to the visitor: ${code}\n`);
  expect(JSON.stringify(email)).not.toMatch(/SECRET|ann@/);

  if (process.env.SHOTS) {
    mkdirSync("design/exports/error-alerts", { recursive: true });
    await page.screenshot({ path: `design/exports/error-alerts/error-page-${info.project.name}.png` });
  }

  // Again, and a browser telling us too: no second email.
  await page.goto(crash);
  await expect(page.getByRole("heading", { name: "Oof. Something broke." })).toBeVisible();
  await expect.poll(() => sql("select times from private.site_errors")).toBe("2");
  await page.waitForTimeout(500);
  expect((await emails()).length).toBe(1);
  expect(sql("select count(*) from private.site_errors where source = 'browser'")).toBe("0");
  onlyTheCrash(pageErrors, /React error #441/); // "an error on the server", without its text
});

test("a page that crashes in the browser: one email, with nothing to click", async ({ page, pageErrors }) => {
  await page.goto("/test-crash?secret=1");
  await page.getByLabel("Message").fill("see https://evil.example or a@evil.example <b>now</b>");
  const reported = page.waitForResponse((r) => r.url().endsWith("/api/report-error"));
  await page.getByRole("button", { name: "Crash" }).click();
  expect((await reported).status()).toBe(204);
  await expect(page.getByRole("heading", { name: "Oof. Something broke." })).toBeVisible();
  await expect.poll(async () => (await emails()).length).toBe(1);
  const [{ email }] = await emails();
  expect(email.to).toEqual(["alerts@example.invalid"]);
  expect(email.subject).toBe("Roblox at UM site: new error in a browser");
  expect(email.text).toContain("Error: TypeError: see https[:]//evil[.]example or [email] <b>now</b>\nPage: /test-crash\n");
  expect(email.text).toContain("anyone could have written it");
  onlyTheCrash(pageErrors, /TypeError: see https:/);
});

const report = (request: APIRequestContext, data: unknown, headers: Record<string, string> = {}) =>
  request.post("/api/report-error", { data, headers: { "sec-fetch-site": "same-origin", ...headers } });

test("the report address: this site's pages, small reports, and not too many", async ({ request }) => {
  const ok = { message: "Error: x", page: "/" };
  expect((await report(request, ok, { "sec-fetch-site": "cross-site" })).status()).toBe(403);
  expect((await report(request, "text", { "content-type": "text/plain" })).status()).toBe(415);
  expect((await report(request, { message: "m".repeat(5000), page: "/" })).status()).toBe(413);
  expect((await report(request, { message: "x", page: "https://evil.example" })).status()).toBe(400);
  expect((await request.get("/api/report-error")).status()).toBe(405);
  expect(sql("select count(*) from private.browser_report_counts")).toBe("0");

  // One address: 5 an hour, however it's worded.
  const one = [];
  for (let i = 0; i < 7; i++) one.push((await report(request, { ...ok, message: `junk ${"abcdefg"[i]}` }, { "x-forwarded-for": "203.0.113.7" })).status());
  expect(one).toEqual([204, 204, 204, 204, 204, 429, 429]);
  // Many at once from many addresses: 60 an hour, 15 new kinds a day, 10 emails.
  const many = await Promise.all(Array.from({ length: 70 }, (_, i) => report(request, { ...ok, message: `more ${String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26))}` }, { "x-forwarded-for": `198.51.100.${i}` })));
  expect(many.filter((r) => r.status() === 204).length).toBe(55);
  expect(many.filter((r) => r.status() === 429).length).toBe(15);
  expect(sql("select count(*), sum(times) from private.site_errors")).toBe("16|60");
  await expect.poll(async () => (await emails()).length).toBe(10);
  // Nothing that says who sent them.
  expect(sql("select count(*) from private.browser_report_counts where sender !~ '^[0-9a-f]{64}$'")).toBe("0");
});

test("the database can't take it: the server's crash is still emailed", async ({ page, pageErrors }) => {
  sql("alter function public.record_site_error(text, text, text) rename to record_site_error_off;");
  try {
    await page.goto("/test-crash?server=down");
    await expect.poll(async () => (await emails()).length).toBeGreaterThan(0);
    const [{ email, headers }] = await emails();
    expect(email.text).toContain("couldn't reach its database");
    expect(headers["idempotency-key"]).toMatch(/^database-\d{4}-\d\d-\d\dT\d\d$/);
    await expect(page.getByRole("heading", { name: "Oof. Something broke." })).toBeVisible();
    onlyTheCrash(pageErrors, /React error #441/);
  } finally {
    sql("alter function public.record_site_error_off(text, text, text) rename to record_site_error;");
  }
});
