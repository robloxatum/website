// What a member sees on Home, the last event when nothing is planned, popups on
// every page, the phone footer, and the officer dashboard and polls in the order
// they're needed during an event.
import { admin, checkInAs, clientAs, createEvent, createUser, rsvpAs, SEEDED, userByUniqname } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, isPhone, signIn, test } from "./support/fixtures";
import type { Browser, Locator } from "@playwright/test";

const HOUR = 60;
const top = async (l: Locator) => (await l.boundingBox())!.y;

async function officerRpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await (await clientAs(await userByUniqname(SEEDED.officer))).rpc(fn, args);
  expect(error, fn).toBeNull();
  return data;
}

/** An officer saves an event: the site's cached event lists are read again. */
async function refreshLists(browser: Browser, id: string) {
  const officer = await browser.newPage();
  await signIn(officer, SEEDED.officer, `/officer/events/${id}?tab=details`);
  await officer.getByLabel("Location").fill(`BBB ${1000 + Math.floor(Math.random() * 8999)}`);
  await officer.getByRole("button", { name: "Save changes" }).click();
  await expect(officer.getByText("Saved!")).toBeVisible();
  await officer.close();
}

/** In batches: hundreds of ids (late in a full run) are too long for one request. */
async function updateEvents(ids: string[], patch: Record<string, unknown>) {
  for (let i = 0; i < ids.length; i += 50) {
    const { error } = await admin.from("events").update(patch).in("id", ids.slice(i, i + 50));
    expect(error, "update events").toBeNull();
  }
}

/** Only these events are on the public site while `run` runs; then the others are back. */
async function withOnly(browser: Browser, ids: string[], run: () => Promise<void>) {
  const { data, error } = await admin.from("events").select("id, state, checkin_open").neq("state", "archived").not("id", "in", `(${ids.join(",")})`);
  expect(error).toBeNull();
  const others = data as { id: string; state: string; checkin_open: boolean }[];
  try {
    await updateEvents(others.map((e) => e.id), { state: "archived" });
    await refreshLists(browser, ids[0]);
    await run();
  } finally {
    for (const state of ["active", "cancelled"]) await updateEvents(others.filter((e) => e.state === state).map((e) => e.id), { state });
    // Archiving closed their check-in.
    await updateEvents(others.filter((e) => e.checkin_open).map((e) => e.id), { checkin_open: true });
    await refreshLists(browser, ids[0]);
  }
}

test("Home: members get a hello and their next event, then Play once they're checked in; visitors get Join", async ({ page, browser }, testInfo) => {
  const next = await createEvent({ title: "Home Next Night", startMin: 72 * HOUR, endMin: 74 * HOUR });
  const live = await createEvent({ title: "Home Live Night", open: true, startMin: -47 * HOUR, endMin: 2 * HOUR });
  const mia = await createUser({ fullName: "Mia Member", nickname: "Mia" });
  const main = page.locator("main");
  const hero = main.getByTestId("member-hero");
  await withOnly(browser, [next.id], async () => {
    await signIn(page, mia, "/");
    await expect(hero.getByRole("heading", { name: "Hey Mia!" })).toBeVisible();
    await expect(hero).toContainText("Home Next Night");
    await expect(main.getByRole("link", { name: "Join", exact: true })).toHaveCount(0);
    await expect(main.getByText(/Join with umich/)).toHaveCount(0);
    await expect(hero.getByRole("link", { name: /check in/i })).toHaveCount(0); // days away
    await hero.getByRole("button", { name: "I’m going" }).click();
    await expect(hero.getByRole("button", { name: "You’re going" })).toHaveAttribute("aria-pressed", "true");
    await page.screenshot({ path: testInfo.outputPath("home-member.png") });
    await expectLayoutOk(page, "home, member");
    await expectAccessible(page, "home, member");
  });
  await withOnly(browser, [next.id, live.id], async () => {
    await page.goto("/");
    await expect(hero).toContainText("Home Live Night");
    await expect(hero.getByRole("link", { name: "Check in" })).toHaveAttribute("href", "/checkin");
    expect(await checkInAs(mia, live.code)).toBe("ok");
    await page.reload();
    await expect(hero.getByRole("link", { name: "Play" })).toHaveAttribute("href", "/play");
    await expect(hero.getByRole("button", { name: /going/ })).toHaveCount(0);
  });
  await page.context().clearCookies();
  await page.goto("/");
  await expect(main.getByRole("link", { name: "Join", exact: true })).toHaveCount(2);
  await expect(hero).toHaveCount(0);
  // Home shows the three that started first: this one, from two days ago, would hide other tests' events.
  await updateEvents([live.id], { state: "archived" });
});

test("Home and Events with nothing planned: past events, and one way to hear about the next", async ({ page, browser }, testInfo) => {
  const over = await createEvent({ title: "The Last Game Night", startMin: -26 * HOUR, endMin: -24 * HOUR });
  await withOnly(browser, [over.id], async () => {
    await page.goto("/");
    const panel = page.locator("main section").filter({ has: page.getByRole("heading", { name: "Latest Event" }) });
    await expect(panel.getByRole("link", { name: "The Last Game Night" })).toHaveAttribute("href", `/events/${over.id}`);
    await expect(panel).toContainText("The next one will be announced soon.");
    await expect(page.getByRole("heading", { name: "Upcoming Events" })).toHaveCount(0);
    await expect(page.locator("main").getByRole("link", { name: /event updates|mailing list/i })).toHaveCount(1);
    await page.goto("/events");
    await expect(page.locator("main").getByRole("heading", { name: "What we've done lately" })).toBeVisible();
    await expect(page.locator("main").getByRole("link", { name: /The Last Game Night/ }).filter({ visible: true })).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath("events-none-upcoming.png"), fullPage: true });
    await expectAccessible(page, "events, none upcoming");
    await page.goto("/");
    await expect(panel).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("home-latest.png"), fullPage: true });
    await expectLayoutOk(page, "home, latest event");
    await expectAccessible(page, "home, latest event");
    await signIn(page, await createUser({ fullName: "Ned Next", nickname: "Ned" }), "/");
    await expect(page.getByTestId("member-hero")).toContainText("No event on the calendar yet.");
  });
});

test("a live question pops up on whatever page the member has open; not for someone who isn't there", async ({ page, browser }) => {
  const event = await createEvent({ open: true });
  const here = await createUser();
  expect(await checkInAs(here, event.code)).toBe("ok");
  await signIn(page, here, "/links");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const away = await browser.newPage();
  await signIn(away, await createUser(), "/links");
  await expect(away.getByRole("heading", { level: 1 })).toBeVisible();
  await officerRpc("ask_event_question", { p_event_id: event.id, p_text: "Seen anywhere?" });
  await expect(page.getByRole("dialog", { name: "Seen anywhere?" })).toBeVisible();
  await expect(away.getByRole("dialog")).toHaveCount(0);
  await away.close();
});

test("phones: the footer is short", async ({ page }) => {
  test.skip(!isPhone(page), "phones only");
  await page.goto("/links");
  const footer = page.locator("footer");
  const { height, padding } = await footer.evaluate((f) => ({ height: f.getBoundingClientRect().height, padding: parseFloat(getComputedStyle(f).paddingBottom) }));
  expect(height - padding).toBeLessThan(page.viewportSize()!.height / 2);
  for (const l of await footer.getByRole("link").all()) expect((await l.boundingBox())!.height, await l.innerText()).toBeGreaterThanOrEqual(24);
});

test("officer dashboard: the event first on phones, totals in one row, the backup last", async ({ page }) => {
  await createEvent({ open: true });
  await signIn(page, SEEDED.officer, "/officer");
  const events = page.getByRole("heading", { name: "Live and upcoming" });
  await expect(page.getByText("Next up")).toHaveCount(0); // it's on now
  await expect(events).toBeVisible();
  const totals = await Promise.all(["Upcoming events", "Total members", "Total check-ins"].map((t) => top(page.getByText(t, { exact: true }))));
  expect(Math.max(...totals) - Math.min(...totals)).toBeLessThan(20);
  if (isPhone(page)) expect(await top(events)).toBeLessThan(totals[0]);
  expect(await top(page.getByRole("link", { name: "Download full backup" }))).toBeGreaterThan(Math.max(...totals, await top(page.getByRole("heading", { name: "Past Events" }))));
  await expectLayoutOk(page, "officer dashboard");
  await expectAccessible(page, "officer dashboard");
});

test("officer pages: headings don't skip a level", async ({ page }) => {
  await createEvent({ open: true });
  await signIn(page, SEEDED.officer, "/officer");
  for (const path of ["/officer", "/officer/events", "/officer/announcement"]) {
    await page.goto(path);
    await expect(page.locator("main").getByRole("heading", { level: 2 }).first()).toBeVisible();
    const levels = await page.locator("main").locator("h1:visible, h2:visible, h3:visible, h4:visible").evaluateAll((hs) => hs.map((h) => Number(h.tagName[1])));
    for (const [i, l] of levels.entries()) expect(l - (levels[i - 1] ?? 0), `${path}: ${levels}`).toBeLessThanOrEqual(1);
  }
});

test("polls: the open one is first, with the form folded under it", async ({ page }) => {
  const event = await createEvent({ open: true });
  const make = (q: string) => officerRpc("create_event_poll", { p_event_id: event.id, p_question: q, p_kind: "single", p_options: ["Yes", "No"], p_max_picks: null, p_correct: null });
  const running = await make("Running?");
  await make("Draft?");
  await officerRpc("open_event_poll", { p_poll_id: running });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=polls`);
  const fold = page.getByRole("button", { name: "New poll" });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  const order = [await top(page.getByRole("article", { name: "Running?" })), await top(fold), await top(page.getByRole("article", { name: "Draft?" }))];
  expect(order).toEqual([...order].sort((a, b) => a - b));

  // What's typed stays while it's folded; making the poll folds it again.
  const form = page.getByRole("form", { name: "Create poll" });
  await fold.click();
  await form.getByLabel("Poll question").fill("Third?");
  await fold.click();
  await expect(form).toBeHidden();
  await fold.click();
  await expect(form.getByLabel("Poll question")).toHaveValue("Third?");
  await form.getByLabel("Option 1", { exact: true }).fill("Yes");
  await form.getByLabel("Option 2", { exact: true }).fill("No");
  await form.getByRole("button", { name: "Create poll" }).click();
  await expect(page.getByRole("article", { name: "Third?" })).toBeVisible();
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(fold).toBeFocused();
});

test("attendance: someone who's here shows Here", async ({ page }) => {
  const event = await createEvent({ open: true });
  const u = await createUser({ fullName: "Hana Present" });
  await rsvpAs(u, event.id);
  expect(await checkInAs(u, event.code)).toBe("ok");
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=attendance`);
  const [here, left] = ["Here: Hana Present", "Left: Hana Present"].map((name) => page.getByRole("button", { name }));
  await expect(here).toHaveAttribute("aria-pressed", "true");
  await left.click();
  await expect(left).toHaveAttribute("aria-pressed", "true");
  await expect(here).toHaveAttribute("aria-pressed", "false");
  await here.click();
  await expect(here).toHaveAttribute("aria-pressed", "true");
  await expect(left).toHaveAttribute("aria-pressed", "false");
});
