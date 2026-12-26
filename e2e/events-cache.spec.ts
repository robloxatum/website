// A saved change shows on every public page, even when those pages were already
// being refreshed, with the old list in hand, at that very moment
// (src/lib/refresh-cache.ts). The ordinary case is in events.spec.ts. And if the
// database stops answering, the last good lists stay up (src/lib/last-good.ts).
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";
import { admin, createEvent, SEEDED } from "./support/db";
import { expect, signIn, test } from "./support/fixtures";

const HOUR = 60; // minutes

function sql(query: string): string {
  const r = spawnSync("docker", ["exec", "-i", "supabase_db_website", "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-qAt"], { input: query, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout;
}

// getEventLists() reads the events and, alongside, past events' counts. Slow
// counts keep a page's refresh going well after it has read the events.
const COUNTS = "public.public_past_event_counts()";
let original = "";
const slowDown = (seconds: number) => {
  original = sql(`select pg_get_functiondef('${COUNTS}'::regprocedure)`);
  sql(`create or replace function ${COUNTS} returns table (event_id uuid, attendance int) language plpgsql volatile security definer set search_path = ''
       as $$ begin perform pg_catalog.pg_sleep(${seconds}); end $$;`);
};
const fullSpeed = () => {
  if (original) sql(original);
  original = "";
};
test.afterEach(fullSpeed);

/** "YYYY-MM-DDTHH:MM" in club time, for the form's date boxes. */
function clubInput(d: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Detroit", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

test("saves made while the public pages are being refreshed still show", async ({ page: first, browser, request }) => {
  test.skip(test.info().project.name !== "desktop", "server caching: once is enough");
  const run = Date.now().toString(36);
  const title = (what: string) => `Cache ${what} ${run}`;
  // Started long ago, so they lead every list: home shows three, /join one.
  const make = (what: string, hoursAgo: number) => createEvent({ title: title(what), startMin: -hoursAgo * HOUR, endMin: 3 * HOUR, location: `Old Place ${run}` });
  const [edited, deleted, archived, cancelled, other] = [await make("edited", 45), await make("deleted", 44), await make("archived", 43), await make("cancelled", 42), await createEvent()];

  const context = await browser.newContext();
  const tab = async (path: string): Promise<Page> => {
    const p = await context.newPage();
    await signIn(p, SEEDED.officer, path);
    p.on("dialog", (d) => void d.accept());
    return p;
  };
  const details = (id: string) => `/officer/events/${id}?tab=details`;
  const tabs = { edit: await tab(details(edited.id)), del: await tab(details(deleted.id)), archive: await tab(details(archived.id)), cancel: await tab(details(cancelled.id)), create: await tab("/officer/events/new") };
  await tabs.edit.getByLabel("Location").fill(`New Place ${run}`);
  await tabs.create.getByLabel("Title").fill(title("created"));
  await tabs.create.getByLabel("Starts").fill(clubInput(new Date(Date.now() - 46 * HOUR * 60_000)));
  await tabs.create.getByLabel("Ends").fill(clubInput(new Date(Date.now() + 3 * HOUR * 60_000)));
  await tabs.create.getByLabel("Location").fill("BBB 1670");
  first.on("dialog", (d) => void d.accept());
  await signIn(first, SEEDED.officer, details(other.id));

  const visitor = await browser.newPage();
  const read = async (path: string) => (await request.get(path)).text();
  try {
    // An earlier save makes the pages out of date; visitors start refreshing them…
    slowDown(1.8); // under the 2 seconds a read gets
    await first.getByRole("button", { name: "Cancel event" }).click();
    await first.waitForTimeout(300);
    const refreshes = ["/events", "/", "/join"].map(read);
    await first.waitForTimeout(300);
    fullSpeed(); // (the ones under way stay slow)

    // …and officers save while that's happening.
    const row = async (id: string) => (await admin.from("events").select("state, location").eq("id", id).maybeSingle()).data;
    await Promise.all([
      tabs.edit.getByRole("button", { name: "Save changes" }).click(),
      tabs.del.getByRole("button", { name: "Delete event" }).click(),
      tabs.archive.getByRole("button", { name: "Archive event" }).click(),
      tabs.cancel.getByRole("button", { name: "Cancel event" }).click(),
      tabs.create.getByRole("button", { name: "Create event" }).click(),
    ]);
    await expect
      .poll(async () => [(await row(edited.id))?.location, await row(deleted.id), (await row(archived.id))?.state, (await row(cancelled.id))?.state])
      .toEqual([`New Place ${run}`, null, "archived", "cancelled"]);
    await Promise.all(refreshes);

    // What each page shows, as a visitor gets it.
    const shown = async () => {
      const cards = async (path: string) => {
        await visitor.goto(path);
        // Parts that streamed in wait in a hidden box at the end of the page, for
        // up to 0.3 s after it has loaded, before they show: read it after that.
        await expect(visitor.locator('body > div[hidden][id^="S:"]')).toHaveCount(0);
        const texts = await visitor.locator("main a[href^='/events/']").filter({ hasText: `${run}` }).allInnerTexts();
        return (what: string) => texts.filter((t) => t.includes(title(what))).join().toLowerCase();
      };
      const lists = { events: await cards("/events"), home: await cards("/"), join: await cards("/join") };
      const edit = (list: (what: string) => string) => list("edited").includes(`new place ${run}`) && !list("edited").includes("old place");
      return {
        events: { created: !!lists.events("created"), edited: edit(lists.events), deleted: !!lists.events("deleted"), archived: !!lists.events("archived"), cancelled: lists.events("cancelled").replace(title("cancelled").toLowerCase(), "").includes("cancelled") },
        home: { created: !!lists.home("created"), edited: edit(lists.home), deleted: !!lists.home("deleted"), archived: !!lists.home("archived"), cancelled: !!lists.home("cancelled") },
        join: { created: !!lists.join("created") },
      };
    };
    await expect.poll(shown, { timeout: 15_000, intervals: [500] }).toEqual({
      events: { created: true, edited: true, deleted: false, archived: false, cancelled: true },
      home: { created: true, edited: true, deleted: false, archived: false, cancelled: false },
      join: { created: true },
    });
  } finally {
    await visitor.close();
    await context.close();
    await admin.from("events").delete().like("title", `Cache % ${run}`);
    await admin.from("events").delete().eq("id", other.id);
  }
});

/** The local database's API, which every read goes through. Signing in is separate. */
const databaseApi = (command: "stop" | "start") => {
  const r = spawnSync("docker", [command, ...(command === "stop" ? ["-t", "1"] : []), "supabase_rest_website"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
};

// Always back up, and answering, before the next test (even if this one is cut short).
test.afterEach(async () => {
  databaseApi("start");
  await expect.poll(async () => (await admin.from("events").select("id").limit(1)).error, { timeout: 30_000 }).toBeNull();
  await admin.from("events").delete().like("title", "Outage %");
});

test("the database goes down just after a save: the public pages keep the last good lists", async ({ page, browser, request }) => {
  test.skip(test.info().project.name !== "desktop", "server caching: once is enough");
  const title = `Outage ${Date.now().toString(36)}`;
  const event = await createEvent({ title, startMin: -47 * HOUR, endMin: 3 * HOUR, location: "Old Room" });
  await admin.from("announcements").delete().not("id", "is", null);
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=details`);
  const visitor = await browser.newPage();
  const paths = ["/events", "/", "/join", `/events/${event.id}`];
  try {
    await page.getByLabel("Location").fill("New Room");
    await page.getByRole("button", { name: "Save changes" }).click();
    for (const path of paths) await expect.poll(async () => (await request.get(path)).text()).toContain("New Room");

    await page.goto("about:blank"); // the officer page keeps asking the database

    // The save's second refresh, about 5 seconds after it, now finds no database.
    databaseApi("stop");
    const answers = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/events?select=id&limit=1`, {
      headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY! },
      signal: AbortSignal.timeout(1000),
    }).then((r) => r.ok, () => false);
    expect(answers).toBe(false);
    await visitor.waitForTimeout(7000);
    for (let visit = 1; visit <= 2; visit++) {
      for (const path of paths) {
        const res = await visitor.goto(path);
        expect(res?.status(), path).toBe(200);
        await expect(visitor.locator("main").getByText(title).first(), `${path}, visit ${visit}`).toBeVisible({ timeout: 5000 });
        await expect(visitor.locator("main").getByText("New Room").first(), `${path}, visit ${visit}`).toBeVisible({ timeout: 5000 });
      }
      // Officer-edited content too.
      await visitor.goto("/links");
      await expect(visitor.locator("main a[href*='discord']").first()).toBeVisible({ timeout: 5000 });
    }
  } finally {
    await visitor.close();
  }
});
