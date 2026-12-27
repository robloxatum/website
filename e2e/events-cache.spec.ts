// A saved change shows on every public page, even when those pages were already
// being refreshed, with the old list in hand, at that very moment
// (src/lib/refresh-cache.ts). The ordinary case is in events.spec.ts. And if the
// database stops answering, the last good lists stay up (src/lib/last-good.ts).
import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import type { Locator, Page } from "@playwright/test";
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

// Saves to events called "Left …" wait for a lock this file holds, so an officer
// can leave during one, however slow the machine is.
const HELD = "e2e_held_save";
const LOCK = 727_001;
let holder: ChildProcessWithoutNullStreams | null = null;
const holdSaves = async () => {
  sql(`create or replace function private.${HELD}() returns trigger language plpgsql security definer as $$ begin perform pg_catalog.pg_advisory_xact_lock_shared(${LOCK}); return new; end $$;
       create or replace trigger ${HELD} before update on public.events for each row when (new.title like 'Left %') execute function private.${HELD}();`);
  const held = spawn("docker", ["exec", "-i", "supabase_db_website", "psql", "-U", "postgres", "-qAt"]);
  holder = held;
  const ready = new Promise<void>((resolve) => held.stdout.once("data", () => resolve()));
  held.stdin.write(`select pg_advisory_lock(${LOCK});\n`);
  await ready;
};
const waitingSaves = () => Number(sql(`select count(*) from pg_locks where locktype = 'advisory' and objid = ${LOCK} and not granted`));
/** The saves go through (closing the session drops its lock). */
const letSavesGo = async () => {
  const held = holder;
  holder = null;
  if (!held) return;
  const closed = new Promise((resolve) => held.once("close", resolve));
  held.stdin.end();
  await closed;
};
test.afterEach(async () => {
  await letSavesGo();
  sql(`drop trigger if exists ${HELD} on public.events; drop function if exists private.${HELD}();`);
});

test("an officer who leaves before their save has answered: the old lists still can't stay up", async ({ browser, request }) => {
  test.skip(test.info().project.name !== "desktop", "server caching: once is enough");
  const run = Date.now().toString(36);
  const [edited, cancelled, other] = [
    await createEvent({ title: `Left edited ${run}`, startMin: -45 * HOUR, endMin: 3 * HOUR, location: `Old Place ${run}` }),
    await createEvent({ title: `Left cancelled ${run}`, startMin: -44 * HOUR, endMin: 3 * HOUR }),
    await createEvent({ title: `Left first ${run}` }),
  ];
  const context = await browser.newContext();
  const tab = async (id: string) => {
    const p = await context.newPage();
    p.on("dialog", (d) => void d.accept());
    await signIn(p, SEEDED.officer, `/officer/events/${id}?tab=details`);
    return p;
  };
  const [edit, cancel, first] = [await tab(edited.id), await tab(cancelled.id), await tab(other.id)];
  await edit.getByLabel("Location").fill(`New Place ${run}`);
  const read = async () => (await request.get("/events")).text();
  const row = async (id: string) => (await admin.from("events").select("state, location").eq("id", id).single()).data;
  /** Press each button, and leave its page while its save is still waiting. */
  const pressAndLeave = async (...buttons: Locator[]) => {
    await holdSaves();
    await Promise.all(buttons.map((b) => b.click()));
    await expect.poll(waitingSaves).toBe(buttons.length);
    await Promise.all(buttons.map((b) => b.page().goto("about:blank")));
  };
  try {
    // An earlier save makes the lists out of date. (That officer leaves too:
    // nobody's second refresh covers for another's.)
    await pressAndLeave(first.getByRole("button", { name: "Cancel event" }));
    slowDown(1.4); // well under the 2 seconds a read gets
    await letSavesGo();
    await expect.poll(async () => (await row(other.id))?.state).toBe("cancelled");
    await edit.waitForTimeout(300);
    // Two officers save and leave; a visitor's refresh reads the old list just before those saves go through.
    await pressAndLeave(edit.getByRole("button", { name: "Save changes" }), cancel.getByRole("button", { name: "Cancel event" }));
    const refresh = read();
    await edit.waitForTimeout(200);
    fullSpeed();
    await letSavesGo();
    await expect.poll(async () => [(await row(edited.id))?.location, (await row(cancelled.id))?.state]).toEqual([`New Place ${run}`, "cancelled"]);
    // The refresh ends, and its old copy is what visitors get, until the second pass.
    await refresh;
    await edit.waitForTimeout(1500);
    expect((await read()).includes(`Old Place ${run}`), "the old copy is up before the second pass").toBe(true);
    await expect.poll(async () => [(await read()).includes(`New Place ${run}`), (await read()).includes(`Old Place ${run}`)], { timeout: 15_000, intervals: [500] }).toEqual([true, false]);
  } finally {
    await context.close();
    await admin.from("events").delete().in("id", [edited.id, cancelled.id, other.id]);
  }
});

test("the refresh address answers only the site itself, and only for what a save refreshes", async ({ request }) => {
  const ask = async (data: unknown, secret = process.env.CRON_SECRET) => (await request.post("/api/refresh", { data, headers: { Authorization: `Bearer ${secret}` } })).status();
  expect((await request.post("/api/refresh", { data: { tag: "events" } })).status()).toBe(401);
  expect(await ask({ tag: "events" }, "wrong")).toBe(401);
  expect((await request.get("/api/refresh")).status()).toBe(405);
  for (const bad of [{}, [], { tag: "everything" }, { tag: "events", path: "/" }, { tag: "events", path: "/events/x" }, { tag: ["events"] }]) expect(await ask(bad), JSON.stringify(bad)).toBe(400);
  expect(await ask({ tag: "events" })).toBe(200);
  expect(await ask({ tag: "events", path: "/events/00000000-0000-4000-8000-000000000000" })).toBe(200);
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
