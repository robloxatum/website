// 36. The fixes from the December bug hunt: screens that stay truthful on a bad
//     connection, two officers at once, and pages that hold long text.
import type { Page } from "@playwright/test";
import { PANEL_READS } from "../src/lib/panel-reads";
import { admin, checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname } from "./support/db";
import { expect, expectAccessible, signIn, test } from "./support/fixtures";

const DB = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/**`;
const blockDatabase = (page: Page) => page.route(DB, (route) => route.abort());

/** Failed requests are the point of these tests: only uncaught errors count. */
const ignoreFailedRequests = (errors: string[]) => {
  const other = errors.filter((e) => !/Failed to load resource|WebSocket|ERR_|Live refresh failed/.test(e));
  errors.splice(0, errors.length, ...other);
};
const officerRpc = async (fn: string, args: Record<string, unknown>) => {
  const { data, error } = await (await clientAs(await userByUniqname(SEEDED.officer))).rpc(fn, args);
  expect(error, fn).toBeNull();
  return data;
};

test("officer panels keep working when the browser can't reach the database, and say so when nothing can", async ({ page, pageErrors }) => {
  test.slow();
  const event = await createEvent({ open: true });
  expect(await checkInAs(await createUser({ fullName: "Ada Lovelace" }), event.code)).toBe("ok");
  await blockDatabase(page);
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=teams`);
  const teams = page.getByRole("region", { name: "Teams" });
  await teams.getByRole("button", { name: "Roll call" }).click();
  await expect(teams.getByTestId("roll-call-count")).toContainText("0 answered, 1 to go");
  await teams.getByRole("button", { name: "End roll call" }).click();
  await expect(teams.getByTestId("roll-call-result")).toBeVisible();
  await teams.getByRole("button", { name: "Set up teams" }).click();
  await teams.getByRole("button", { name: "Lock teams" }).click();
  await expect(teams.getByRole("button", { name: "Unlock teams" })).toBeVisible();

  await page.goto(`/officer/events/${event.id}?tab=polls`);
  const form = page.getByRole("form", { name: "Create poll" });
  await form.getByLabel("Poll question").fill("Pizza?");
  await form.getByLabel("Option 1", { exact: true }).fill("Yes");
  await form.getByLabel("Option 2", { exact: true }).fill("No");
  await form.getByRole("button", { name: "Create poll" }).click();
  await expect(page.getByRole("article", { name: "Pizza?" })).toBeVisible();
  const notice = page.getByText("Live updates aren't working. Reload to see changes.");
  await expect(notice).toBeHidden();

  // Our own server doesn't answer either.
  await page.route("**/live?panel=*", (route) => route.abort());
  await expect(notice).toBeVisible({ timeout: 25_000 });
  await expect(page.getByRole("article", { name: "Pizza?" })).toBeVisible();
  await expectAccessible(page, "stale notice");
  await page.unroute("**/live?panel=*");
  await expect(notice).toBeHidden({ timeout: 25_000 });
  ignoreFailedRequests(pageErrors);
});

test("the live panel data is for officers only", async ({ page }) => {
  const event = await createEvent({ open: true });
  // Something to find in every panel, and a member who's checked in to the event.
  const member = await createUser({ fullName: "Secret Attendee" });
  expect(await checkInAs(member, event.code)).toBe("ok");
  await officerRpc("ask_event_question", { p_event_id: event.id, p_text: "Best map?" });
  await officerRpc("create_event_poll", { p_event_id: event.id, p_question: "Pizza?", p_kind: "single", p_options: ["Yes", "No"], p_max_picks: null, p_correct: null });
  const panels = ["presence", "teams", "questions", "polls", "checkin"] as const;
  const read = (panel: string) => page.request.get(`/officer/events/${event.id}/live?panel=${panel}`);
  const refused = async (who: string) => {
    for (const panel of panels) {
      const res = await read(panel);
      expect(res.status(), `${who}: ${panel}`).toBe(403);
      expect(await res.text(), `${who}: ${panel}`).toBe("Officers only");
    }
  };
  await refused("signed out");
  await signIn(page, member, "/");
  await refused("member");

  // The database refuses the same reads by itself: the route's check isn't all there is.
  const asMember = await clientAs(member);
  for (const panel of ["presence", "teams"] as const) await expect(PANEL_READS[panel](asMember, event.id), panel).rejects.toThrow();
  const { data: polls } = await asMember.from("event_polls").select("id").eq("event_id", event.id);
  const { data: questions } = await asMember.from("event_questions").select("id").eq("event_id", event.id);
  expect([polls ?? [], questions ?? []]).toEqual([[], []]);

  await signIn(page, SEEDED.officer, "/");
  for (const panel of panels) expect((await read(panel)).status(), panel).toBe(200);
  const ok = await page.request.get(`/officer/events/${event.id}/live?panel=checkin`);
  expect(ok.headers()["cache-control"]).toContain("no-store");
  expect((await ok.json()).flags.checkin_open).toBe(true);
  expect((await page.request.get(`/officer/events/${event.id}/live?panel=toString`)).status()).toBe(404);
});

test("projector screens keep the poll and question on screen when the connection drops", async ({ page, context, pageErrors }) => {
  test.slow();
  const event = await createEvent({ open: true });
  const questionId = await officerRpc("ask_event_question", { p_event_id: event.id, p_text: "Best map?" });
  const pollId = await officerRpc("create_event_poll", { p_event_id: event.id, p_question: "Pizza?", p_kind: "single", p_options: ["Yes", "No"], p_max_picks: null, p_correct: null });
  await signIn(page, SEEDED.officer, "/officer");
  const base = `/officer/events/${event.id}`;
  const screens = [`${base}/polls/${pollId}`, `${base}/present/poll/${pollId}`, `${base}/present/question/${questionId}`, `${base}/answers`];
  const pages = await Promise.all(
    screens.map(async (url) => {
      const p = await context.newPage();
      await p.goto(url);
      await expect(p.getByRole("heading", { name: url.includes("oll") ? "Pizza?" : "Best map?" })).toBeVisible();
      await blockDatabase(p);
      return p;
    }),
  );
  // Longer than the 10-second re-read and the database client's own retries.
  await page.waitForTimeout(20_000);
  for (const [i, p] of pages.entries()) {
    await expect(p.getByRole("heading", { name: screens[i].includes("oll") ? "Pizza?" : "Best map?" })).toBeVisible();
    await expect(p.getByText(/removed|deleted|No question yet/)).toHaveCount(0);
  }
  // Really deleted, and the connection is back: now it says so.
  await officerRpc("delete_event_question", { p_question_id: questionId });
  await pages[2].unroute(DB);
  await expect(pages[2].getByText("This question was removed")).toBeVisible({ timeout: 20_000 });
  ignoreFailedRequests(pageErrors);
});

test("two officers edit the same event: the second save doesn't undo the first", async ({ page, browser, pageErrors }, testInfo) => {
  test.slow();
  const event = await createEvent({ title: "Shared Event", startMin: 600, endMin: 720 });
  const other = await browser.newContext({ ...testInfo.project.use });
  const second = await other.newPage();
  const details = `/officer/events/${event.id}?tab=details`;
  await signIn(page, SEEDED.officer, details);
  await signIn(second, SEEDED.owner, details);
  await expect(second.getByLabel("Title")).toHaveValue("Shared Event");

  await second.getByLabel("Location").fill("DOW 2020");
  await page.getByLabel("Title").fill("Renamed Event");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved!")).toBeVisible();
  await second.getByRole("button", { name: "Save changes" }).click();
  await expect(second.getByText("Someone else changed this event")).toBeVisible();
  await expect(second.getByLabel("Location")).toHaveValue("DOW 2020");
  const row = async () => (await admin.from("events").select("title, location").eq("id", event.id).single()).data;
  expect(await row()).toEqual({ title: "Renamed Event", location: "BBB 1670" });

  await second.reload();
  await expect(second.getByLabel("Title")).toHaveValue("Renamed Event");
  await second.getByLabel("Location").fill("DOW 2020");
  await second.getByRole("button", { name: "Save changes" }).click();
  await expect(second.getByText("Saved!")).toBeVisible();
  expect(await row()).toEqual({ title: "Renamed Event", location: "DOW 2020" });

  // Saving twice in a row on one page isn't a conflict with yourself. Neither is check-in opening.
  await admin.from("events").update({ checkin_open: true }).eq("id", event.id);
  await second.getByLabel("Location").fill("DOW 3030");
  await second.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(row).toEqual({ title: "Renamed Event", location: "DOW 3030" });
  expect(pageErrors).toEqual([]);
  await other.close();
});

test("live popups wait until the check-in result is closed", async ({ page }) => {
  const event = await createEvent({ open: true });
  await officerRpc("ask_event_question", { p_event_id: event.id, p_text: "Best map?" });
  const member = await createUser();
  await signIn(page, member, `/checkin?code=${event.code}`);
  await expect(page.getByRole("heading", { name: "You're checked in!" })).toBeVisible();
  await page.waitForTimeout(3000);
  const popup = page.getByRole("dialog", { name: "Best map?" });
  await expect(popup).toBeHidden();
  await expect(page.getByRole("heading", { name: "You're checked in!" })).toBeVisible();
  await page.getByRole("link", { name: "Go to Play" }).click();
  await expect(popup).toBeVisible();
});

/** How much wider than the screen the page is, at a phone's width. */
async function sidewaysAt(page: Page, url: string, width = 375) {
  await page.setViewportSize({ width, height: 740 });
  await page.goto(url);
  await expect(page.locator("h1").first()).toBeVisible();
  await page.waitForTimeout(300);
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

test("a long address doesn't make the events list scroll sideways on phones", async ({ page }) => {
  const event = await createEvent({ title: "Long Address Night", startMin: -1200, endMin: 420, location: "Central Campus Classroom Building Room 1420, north entrance" });
  // Started first, so it's among the three on the home page. Saved on the site, so the cached lists have it.
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=details`);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved!")).toBeVisible();
  await page.setViewportSize({ width: 375, height: 740 });
  for (const url of ["/events", "/"]) {
    await expect(async () => {
      await page.goto(url);
      await expect(page.getByText(/^Central Campus Classroom Building Room 1420/).filter({ visible: true }).first()).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 12_000 });
    expect(await sidewaysAt(page, url), url).toBeLessThanOrEqual(0);
  }
  await admin.from("events").delete().eq("id", event.id);
});

test("long links and unbroken text wrap on phones: event page and announcement", async ({ page }) => {
  const event = await createEvent({ title: "W".repeat(60), location: "R".repeat(80) });
  await admin.from("events").update({ description: `See https://example.com/${"longpath".repeat(40)}` }).eq("id", event.id);
  expect(await sidewaysAt(page, `/events/${event.id}`)).toBeLessThanOrEqual(0);
  await signIn(page, SEEDED.officer, "/officer");
  expect(await sidewaysAt(page, `/officer/events/${event.id}?tab=details`)).toBeLessThanOrEqual(0);

  await page.goto("/officer/announcement");
  await page.getByLabel("Message").fill("W".repeat(140));
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Published.")).toBeVisible();
  expect(await sidewaysAt(page, "/officer/announcement")).toBeLessThanOrEqual(0);
  expect(await sidewaysAt(page, "/")).toBeLessThanOrEqual(0);
  // The text stops before the X.
  const bar = page.getByRole("region", { name: "Announcement" });
  const text = (await bar.locator("p").boundingBox())!;
  const close = (await bar.getByRole("button", { name: "Dismiss announcement" }).boundingBox())!;
  expect(text.x + text.width).toBeLessThanOrEqual(close.x);
  await page.goto("/officer/announcement");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Clear" }).click();
  await expect(page.getByText("Cleared.")).toBeVisible();
  await admin.from("events").delete().eq("id", event.id);
});

test("Play is never blank when its data can't load", async ({ page, pageErrors }) => {
  test.slow();
  const event = await createEvent({ open: true });
  const [onTeam, noTeam] = [await createUser(), await createUser()];
  for (const m of [onTeam, noTeam]) expect(await checkInAs(m, event.code)).toBe("ok");
  const { data: team, error } = await admin.from("event_teams").insert({ event_id: event.id, name: "Red", color: "#dc2626", position: 0 }).select("id").single();
  expect(error).toBeNull();
  expect((await admin.from("event_team_members").insert({ event_id: event.id, user_id: onTeam.id, team_id: team!.id })).error).toBeNull();

  await blockDatabase(page);
  await signIn(page, onTeam, "/play");
  await expect(page.getByTestId("my-team")).toBeVisible();
  await expect(page.getByTestId("my-team").getByText("Couldn't load.")).toBeVisible({ timeout: 20_000 });
  await signIn(page, noTeam, "/play");
  const alert = page.getByRole("main").getByRole("alert").filter({ hasText: "Couldn't load." });
  await expect(alert).toBeVisible({ timeout: 20_000 });
  await page.unroute(DB);
  // Play also tries again by itself: if it gets there first, the button is gone, and that's fine.
  await alert.getByRole("button", { name: "Try again" }).click({ timeout: 5000 }).catch(() => {});
  await expect(page.getByText("Waiting for the game link…")).toBeVisible();
  ignoreFailedRequests(pageErrors);
});

test("the QR screen of a cancelled or archived event says so instead of showing a code", async ({ page }) => {
  test.slow();
  const event = await createEvent({ open: true });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/present`);
  await expect(page.getByRole("button", { name: "Close check-in" })).toBeVisible();
  // Another officer cancels it while this screen is up.
  await admin.from("events").update({ state: "cancelled" }).eq("id", event.id);
  await expect(page.getByRole("heading", { name: "This event is cancelled" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("img", { name: /QR code/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /check-in/ })).toHaveCount(0);
  await expectAccessible(page, "cancelled QR screen");
  await admin.from("events").update({ state: "archived" }).eq("id", event.id);
  await page.reload();
  await expect(page.getByRole("heading", { name: "This event is archived" })).toBeVisible();
});

test("a save the server never answers: the page says so after 15 seconds, and stops saying it if the answer comes", async ({ page }) => {
  test.slow();
  const event = await createEvent({ startMin: 600, endMin: 720 });
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=details`);
  await page.route(`**/officer/events/${event.id}*`, async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await page.getByLabel("Location").fill("DOW 2020");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Saving…" })).toBeVisible();
  const notice = page.getByRole("alert").filter({ hasText: "The server isn't answering" });
  await page.waitForTimeout(10_000);
  await expect(notice).toBeHidden();
  await expect(notice).toBeVisible({ timeout: 10_000 });
  await expect(page.getByLabel("Location")).toHaveValue("DOW 2020");
  await expectAccessible(page, "no answer notice");
  release();
  await expect(notice).toBeHidden();
  await expect(page.getByText("Saved!")).toBeVisible();
});

test("the event page says you're checked in, with Play, instead of asking you to check in", async ({ page }) => {
  const event = await createEvent({ open: true });
  await signIn(page, await createUser(), `/events/${event.id}`);
  const actions = page.getByTestId("primary-actions");
  await actions.getByRole("link", { name: "I'm here: check in" }).click();
  await page.getByLabel("Enter the 5-letter code").fill(event.code);
  await expect(page.getByRole("heading", { name: "You're checked in!" })).toBeVisible();
  // Back to the page they came from: it knows.
  await page.goBack();
  await expect(actions.getByText("You're checked in")).toBeVisible();
  await expect(actions.getByRole("link", { name: /check in/i })).toHaveCount(0);
  await expectAccessible(page, "event page, checked in");
  await actions.getByRole("link", { name: "Play" }).click();
  await expect(page).toHaveURL(/\/play$/);
});

/** The next save on this page reaches the server, but its answer never comes back. */
async function loseNextReply(page: Page) {
  let lost = false;
  await page.route("**/officer/events/**", async (route) => {
    if (route.request().method() !== "POST" || lost) return route.fallback();
    lost = true;
    await route.fetch({ maxRedirects: 0 });
    await route.abort("connectionreset");
  });
}

test("creating an event or a wheel again after a lost reply doesn't make a second one", async ({ page, pageErrors }) => {
  const title = `Once Only ${Date.now()}`;
  await signIn(page, SEEDED.officer, "/officer/events/new");
  await loseNextReply(page);
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Starts").fill("2031-03-01T18:00");
  await page.getByLabel("Ends").fill("2031-03-01T20:00");
  await page.getByLabel("Location").fill("BBB 1670");
  page.on("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Create event" }).click();
  await expect(page.getByText("Connection lost.")).toBeVisible();
  await page.getByLabel("Location").fill("DOW 2020"); // changed before trying again
  await page.getByRole("button", { name: "Create event" }).click();
  await expect(page).toHaveURL(/saved=1/);
  const events = (await admin.from("events").select("id, location").eq("title", title)).data!;
  expect(events).toHaveLength(1);
  expect(events[0].location).toBe("DOW 2020");

  const id = events[0].id;
  // The next new event is a different one, in an empty form.
  await page.getByRole("main").getByRole("link", { name: "Events", exact: true }).filter({ visible: true }).click();
  await page.getByRole("main").locator('a[href="/officer/events/new"]').filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/new$/);
  await expect(page.getByLabel("Title").filter({ visible: true })).toHaveValue("");
  await page.getByLabel("Title").filter({ visible: true }).fill(`${title} again`);
  await page.getByLabel("Starts").filter({ visible: true }).fill("2031-04-01T18:00");
  await page.getByLabel("Ends").filter({ visible: true }).fill("2031-04-01T20:00");
  await page.getByRole("button", { name: "Create event" }).click();
  await expect(page).toHaveURL(/saved=1/);
  expect((await admin.from("events").select("title").eq("id", id).single()).data!.title).toBe(title);
  expect((await admin.from("events").select("id").eq("title", `${title} again`)).data).toHaveLength(1);

  const wheels = async () => (await admin.from("raffle_wheels").select("name").eq("event_id", id)).data!.length;
  await page.goto(`/officer/events/${id}?tab=raffle`);
  const create = async () => {
    await page.getByLabel("Wheel name").fill("Robux gift card");
    await page.getByRole("button", { name: "Create wheel" }).click();
  };
  await create();
  await expect.poll(wheels).toBe(1);
  await expect(page.getByLabel("Wheel name")).toHaveValue("");
  await page.unrouteAll();
  await loseNextReply(page);
  await create(); // a second one with the same name, on purpose
  await expect(page.getByText("Connection lost.")).toBeVisible();
  await page.getByRole("button", { name: "Create wheel" }).click();
  await expect(page.getByLabel("Wheel name")).toHaveValue("");
  expect(await wheels()).toBe(2);
  ignoreFailedRequests(pageErrors);
});

test("RSVP saved but the reply was lost: the button shows what was saved", async ({ page, pageErrors }) => {
  const event = await createEvent({ startMin: 4000, endMin: 4120 });
  await signIn(page, await createUser(), `/events/${event.id}`);
  const toggle = page.getByRole("button", { name: /I.m going|You.re going/ });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await page.route("**/rest/v1/event_rsvps**", async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    await route.fetch();
    await route.abort("connectionreset");
  });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("No connection. Try again.")).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  expect((await admin.from("event_rsvps").select("event_id").eq("event_id", event.id)).data).toEqual([]);
  ignoreFailedRequests(pageErrors);
});

test("when one officer closes check-in, another's screen follows at once", async ({ page }) => {
  const event = await createEvent({ open: true });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/present`);
  await expect(page.getByRole("button", { name: "Close check-in" })).toBeVisible();
  await page.waitForTimeout(3000); // connected
  for (const [open, button] of [[false, "Open check-in"], [true, "Close check-in"]] as const) {
    const owner = await clientAs(await userByUniqname(SEEDED.owner));
    expect((await owner.rpc("set_checkin_open", { p_event_id: event.id, p_open: open })).error).toBeNull();
    await expect(page.getByRole("button", { name: button })).toBeVisible({ timeout: 4000 });
  }
});

test("leaving a half-filled new event asks first", async ({ page }) => {
  await signIn(page, SEEDED.officer, "/officer/events");
  await page.getByRole("main").locator('a[href="/officer/events/new"]').filter({ visible: true }).first().click();
  const back = page.getByRole("main").getByRole("link", { name: "Events", exact: true }).filter({ visible: true });
  const asked: string[] = [];
  let answer = false;
  page.on("dialog", (d) => {
    asked.push(d.type());
    return answer ? d.accept() : d.dismiss();
  });
  // Nothing typed: no question.
  await back.click();
  await expect(page).toHaveURL(/\/officer\/events$/);
  await page.getByRole("main").locator('a[href="/officer/events/new"]').filter({ visible: true }).first().click();
  const title = page.getByLabel("Title").filter({ visible: true });
  await title.fill("Half an event");
  expect(asked).toEqual([]);

  await back.click();
  await expect.poll(() => asked).toEqual(["confirm"]);
  await page.evaluate(() => history.back());
  await expect.poll(() => asked).toEqual(["confirm", "confirm"]);
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/\/officer\/events\/new$/);
  await expect(title).toHaveValue("Half an event");

  answer = true;
  await back.click();
  await expect(page).toHaveURL(/\/officer\/events$/);
  expect(asked).toHaveLength(3);
});

test("a member who opens the officer pages gets no officer tabs, and who to ask", async ({ page }) => {
  await signIn(page, SEEDED.member, "/officer");
  await expect(page.getByRole("heading", { name: "Officers only" })).toBeVisible();
  await expect(page.getByText("ask the club owner")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Officer" })).toHaveCount(0);
  await signIn(page, SEEDED.officer, "/officer");
  await expect(page.getByRole("navigation", { name: "Officer" }).filter({ visible: true })).toHaveCount(1);
});

test("on a phone, hints in the boxes fit and the whole Location box opens the map", async ({ page, context }) => {
  test.slow();
  await page.setViewportSize({ width: 375, height: 740 });
  const event = await createEvent({ open: true, location: "BBB 1670" });
  await signIn(page, SEEDED.owner, "/officer");
  const urls = ["/officer/members", "/officer/announcement", "/officer/content", "/officer/events/new", "/officer/flyer", ...["teams", "polls", "questions", "raffle", "attendance", "details", "checkin"].map((t) => `/officer/events/${event.id}?tab=${t}`)];
  for (const url of urls) {
    await page.goto(url);
    await expect(page.locator("h1").first()).toBeVisible();
    await page.waitForTimeout(300);
    for (const name of ["Post a link", "Set up teams", "Add attendee"]) {
      const open = page.getByRole("button", { name }).filter({ visible: true });
      if (await open.count()) await open.click();
    }
    const cut = await page.evaluate(() => {
      const ctx = document.createElement("canvas").getContext("2d")!;
      return [...document.querySelectorAll<HTMLInputElement>("input[placeholder]")]
        .filter((i) => i.offsetWidth)
        .filter((i) => {
          const s = getComputedStyle(i);
          ctx.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
          // 15% spare: other computers' fonts can be wider.
          return ctx.measureText(i.placeholder).width * 1.15 > i.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
        })
        .map((i) => i.placeholder);
    });
    expect.soft(cut, url).toEqual([]);
  }

  await page.goto(`/events/${event.id}`);
  const map = page.getByRole("link", { name: /^Map/ });
  await context.route(/google\.com/, (r) => r.fulfill({ body: "map" }));
  const card = page.locator("dl > div").filter({ has: map });
  await card.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" })); // clear of the bottom bar
  const box = (await card.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  const [opened] = await Promise.all([context.waitForEvent("page"), page.mouse.click(box.x + box.width - 12, box.y + 12)]);
  expect(opened.url()).toMatch(/google/);
});

test("cancel, restore, archive and delete an event from its page", async ({ page, browser }) => {
  test.slow();
  const event = await createEvent({ title: "Buttons Night", open: true });
  const came = await createUser();
  expect(await checkInAs(came, event.code)).toBe("ok");
  const visitor = await browser.newPage();
  const details = `/officer/events/${event.id}?tab=details`;
  const state = async () => (await admin.from("events").select("state, checkin_open").eq("id", event.id).single()).data;
  await signIn(page, SEEDED.officer, details);
  const press = async (name: string) => {
    if (name !== "Restore event") page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name }).click();
  };

  // Said no: nothing changes.
  page.once("dialog", (d) => d.dismiss());
  await page.getByRole("button", { name: "Cancel event" }).click();
  expect(await state()).toEqual({ state: "active", checkin_open: true });

  await press("Cancel event");
  await expect(page.getByRole("button", { name: "Restore event" })).toBeVisible();
  expect(await state()).toEqual({ state: "cancelled", checkin_open: false });
  await expect(async () => {
    await visitor.goto(`/events/${event.id}`);
    await expect(visitor.getByText("This event is cancelled.")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 12_000 });
  await expect(visitor.getByTestId("primary-actions")).toHaveCount(0);

  await press("Restore event");
  await expect(page.getByRole("button", { name: "Cancel event" })).toBeVisible();
  expect(await state()).toEqual({ state: "active", checkin_open: false });

  await press("Archive event");
  await expect(page.getByRole("button", { name: "Restore event" })).toBeVisible();
  await expect(async () => {
    await visitor.goto(`/events/${event.id}`);
    await expect(visitor.getByText("Buttons Night")).toHaveCount(0, { timeout: 1000 });
  }).toPass({ timeout: 12_000 });
  // Somebody came: it can't be deleted, and their attendance is still there.
  await expect(page.getByRole("button", { name: "Delete event" })).toHaveCount(0);
  await expect(page.getByText("This event can't be deleted")).toBeVisible();
  expect((await admin.from("attendance").select("user_id").eq("event_id", event.id)).data).toHaveLength(1);
  await visitor.close();

  // Nobody came: it can.
  const empty = await createEvent({ title: "Empty Night" });
  await page.goto(`/officer/events/${empty.id}?tab=details`);
  await press("Delete event");
  await expect(page).toHaveURL(/\/officer$/);
  expect((await admin.from("events").select("id").eq("id", empty.id)).data).toEqual([]);
});

test("the owner removes a real check-in with a reason, then adds the member back", async ({ page }) => {
  const event = await createEvent({ open: true });
  const member = await createUser({ fullName: "Mina Mistake" });
  expect(await checkInAs(member, event.code)).toBe("ok");
  const rows = async () => (await admin.from("attendance").select("is_manual").eq("event_id", event.id)).data;
  await signIn(page, SEEDED.owner, `/officer/events/${event.id}?tab=attendance`);
  await page.getByRole("button", { name: "Remove Mina Mistake" }).click();
  const dialog = page.getByRole("dialog", { name: /Remove Mina Mistake/ });
  await dialog.getByLabel("Reason").fill("no");
  await dialog.getByRole("button", { name: "Remove check-in" }).click();
  await expect(dialog.getByText("Give a reason")).toBeVisible();
  expect(await rows()).toHaveLength(1);
  await dialog.getByLabel("Reason").fill("Checked in for a friend");
  await dialog.getByRole("button", { name: "Remove check-in" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Remove Mina Mistake" })).toHaveCount(0);
  expect(await rows()).toEqual([]);

  await page.getByRole("button", { name: "Add attendee" }).click();
  await page.getByLabel("Search members").fill(member.uniqname);
  await page.getByRole("button", { name: /^Pick Mina Mistake/ }).click();
  await page.getByRole("button", { name: "Mark attended" }).click();
  await expect(page.getByText("Marked Mina M. as attended.")).toBeVisible();
  expect(await rows()).toEqual([{ is_manual: true }]);
});

test("game links with and without a server host: what officers post is what members see", async ({ page, browser }) => {
  const event = await createEvent({ open: true });
  const member = await createUser();
  expect(await checkInAs(member, event.code)).toBe("ok");
  const phone = await browser.newPage();
  await signIn(phone, member, "/play");
  await expect(phone.getByText("Waiting for the game link…")).toBeVisible();

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=checkin`);
  await page.getByRole("button", { name: "Post a link" }).click();
  const url = (n: number) => `https://www.roblox.com/share?code=${String(n).repeat(8)}&type=Server`;
  await page.getByLabel("Roblox private server link").fill(url(1));
  await page.getByRole("button", { name: "Add server" }).click();
  await expect(phone.getByRole("link", { name: /Join the game/ })).toHaveAttribute("href", url(1));
  await expect(phone.getByText(/You should be in/)).toHaveCount(0);

  await page.getByRole("button", { name: "Add a server" }).click();
  await page.getByLabel("Roblox private server link").fill(url(2));
  await page.getByLabel("Server host").fill("BlueBuilder");
  await page.getByRole("button", { name: "Add server" }).click();
  await expect(page.getByText("Host: BlueBuilder")).toBeVisible();
  await expect(phone.getByText(/You should be in BlueBuilder/)).toBeVisible();
  await phone.close();
});
