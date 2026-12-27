// 40. The projector: one window per event that follows what officers pick from
//     their own screens; the last pick wins. It keeps its last view when the
//     connection drops, and any computer can be paired with a code, without
//     signing in: it only ever gets what the room may see.
import type { Browser, Page } from "@playwright/test";
import { admin, checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname } from "./support/db";
import { device, open, PUSH_BASE, register, to, type Device } from "./support/push";
import { expect, expectAccessible, expectLayoutOk, signIn, test } from "./support/fixtures";

const rpc = async (fn: string, args: Record<string, unknown>) => {
  const { data, error } = await (await clientAs(await userByUniqname(SEEDED.officer))).rpc(fn, args);
  expect(error, fn).toBeNull();
  return data;
};
const view = (p: Page) => p.getByTestId("projector-view");
const bar = (p: Page) => p.getByTestId("projector-bar");
const PROJECTOR = { width: 1280, height: 720 };

/** Another person's browser, the same size as this one. */
async function another(browser: Browser, page: Page, user?: string, path = "/") {
  const context = await browser.newContext({ viewport: page.viewportSize()! });
  const p = await context.newPage();
  if (user) await signIn(p, user, path);
  return p;
}
/** Exactly one screen: nothing to scroll, nothing cut off sideways. */
const oneScreen = (p: Page) =>
  expect.poll(() => p.evaluate(() => [document.documentElement.scrollHeight - innerHeight, document.documentElement.scrollWidth - innerWidth])).toEqual([0, 0]);

/** An event with people, a poll and a question. */
async function eventNight(title: string, people = ["Ada Lovelace", "Ben Okafor", "Cleo Park", "Dev Shah"]) {
  const event = await createEvent({ open: true, title });
  for (const fullName of people) expect(await checkInAs(await createUser({ fullName }), event.code)).toBe("ok");
  const poll = (await rpc("create_event_poll", { p_event_id: event.id, p_question: "Next game?", p_kind: "single", p_options: ["Doors", "Bedwars"], p_max_picks: null, p_correct: null })) as string;
  await rpc("open_event_poll", { p_poll_id: poll });
  const question = (await rpc("ask_event_question", { p_event_id: event.id, p_text: "What should we play?" })) as string;
  return { event, poll, question };
}

test("two officers switch the projector at once: the last pick wins, and every officer sees what's on", async ({ page, browser }, testInfo) => {
  const { event, poll } = await eventNight("Two Officers Night");
  const url = `/officer/events/${event.id}`;
  await signIn(page, SEEDED.officer, `${url}?tab=polls`);
  await expect(bar(page)).toContainText("Projector isn't open");
  const projector = await page.context().newPage();
  await projector.setViewportSize(PROJECTOR);
  await projector.goto(`${url}/projector`);
  await expect(view(projector)).toHaveAttribute("data-view", "idle");
  await expect(projector.getByRole("heading", { name: "Two Officers Night" })).toBeVisible();
  await expect(projector.getByRole("img", { name: /^QR code for / })).toBeVisible();
  await oneScreen(projector);
  await expect(bar(page)).toContainText("Projector: Check-in QR", { timeout: 15_000 });

  // One officer shows the poll, and its results from their own screen.
  await page.getByRole("button", { name: "Show on projector Next game?" }).click();
  await expect(view(projector)).toHaveAttribute("data-view", "poll");
  await expect(projector.getByRole("heading", { name: "Next game?" })).toBeVisible();
  await expect(projector.getByRole("list", { name: "Options" })).toContainText("Bedwars");
  // Nothing for officers on it.
  await expect(view(projector).getByRole("button")).toHaveCount(0);
  await expect(view(projector).getByRole("link")).toHaveCount(0);
  // Kept back while people vote: there's nothing to show yet, and it says why.
  const results = page.getByRole("button", { name: "Show results", exact: true });
  await expect(results).toBeDisabled();
  await expect(page.getByText("Results show once voting closes.")).toBeVisible();
  // As if they had been made live before it opened.
  expect((await admin.from("event_polls").update({ live_results: true }).eq("id", poll)).error).toBeNull();
  await results.click();
  await expect(projector.getByTestId("voter-count")).toBeVisible();
  await expectAccessible(projector, "projector: poll");
  await projector.screenshot({ path: testInfo.outputPath("projector-poll.png") });

  // Another officer, on another device, shows the question; both see who did.
  const other = await another(browser, page, SEEDED.owner, `${url}?tab=questions`);
  await expect(bar(other)).toContainText("Projector: Poll, set by Oscar O.");
  await other.getByRole("button", { name: "Show on projector What should we play?" }).click();
  await expect(view(projector)).toHaveAttribute("data-view", "question");
  await expect(bar(page)).toContainText("Projector: Question");
  await expect(bar(other)).toContainText("Projector: Question");

  // Both at the same moment, a few times: the window ends on whatever the database has last.
  for (let i = 0; i < 3; i++) {
    await Promise.all([
      bar(page).getByRole("button", { name: "Back to QR" }).click(),
      rpc("set_projector", { p_event_id: event.id, p_view: "question", p_item_id: (await admin.from("event_questions").select("id").eq("event_id", event.id).single()).data!.id }),
    ]);
    await expect(async () => {
      const { data } = await admin.from("event_projector").select("view").eq("event_id", event.id).single();
      expect(await view(projector).getAttribute("data-view")).toBe(data!.view);
      await expect(bar(page)).toContainText(data!.view === "idle" ? "Check-in QR" : "Question", { timeout: 500 });
    }).toPass({ timeout: 10_000 });
    await rpc("set_projector", { p_event_id: event.id, p_view: "question", p_item_id: (await admin.from("event_questions").select("id").eq("event_id", event.id).single()).data!.id });
    await expect(bar(page).getByRole("button", { name: "Back to QR" })).toBeVisible();
  }
  await bar(other).getByRole("button", { name: "Back to QR" }).click();
  await expect(view(projector)).toHaveAttribute("data-view", "idle");
  await expectAccessible(page, "officer page with the projector bar");
  await expectLayoutOk(page, "officer page with the projector bar");
  await other.context().close();
});

test("a dropped connection keeps the last view, with no error, and catches up on its own", async ({ page, pageErrors }) => {
  const { event, poll, question } = await eventNight("Dropped Night");
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/projector`);
  await expect(view(page)).toHaveAttribute("data-view", "idle");
  await rpc("set_projector", { p_event_id: event.id, p_view: "poll", p_item_id: poll });
  await expect(page.getByRole("heading", { name: "Next game?" })).toBeVisible();

  await page.context().setOffline(true);
  await rpc("set_projector", { p_event_id: event.id, p_view: "question", p_item_id: question });
  await page.waitForTimeout(7000); // two tries of its own
  await expect(page.getByRole("heading", { name: "Next game?" })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0); // not Next's own empty announcer
  await expect(page.getByText(/error|offline|wrong|reload/i)).toHaveCount(0);

  await page.context().setOffline(false);
  await expect(page.getByRole("heading", { name: "What should we play?" })).toBeVisible({ timeout: 15_000 });

  // Live updates alone blocked: its own question every few seconds is enough.
  await page.routeWebSocket(/realtime/, (ws) => ws.close());
  await page.reload();
  await expect(view(page)).toHaveAttribute("data-view", "question");
  await rpc("set_projector", { p_event_id: event.id, p_view: "poll", p_item_id: poll });
  await expect(page.getByRole("heading", { name: "Next game?" })).toBeVisible({ timeout: 8000 });

  // The poll is deleted while it's up: back to the check-in screen, never an empty one.
  await rpc("delete_event_poll", { p_poll_id: poll });
  await expect(view(page)).toHaveAttribute("data-view", "idle", { timeout: 8000 });
  // The requests that couldn't get through are logged by the browser itself; anything else still fails the test.
  const real = pageErrors.filter((e) => !/Failed to load resource|ERR_|WebSocket/.test(e));
  pageErrors.splice(0, pageErrors.length, ...real);
});

test("pairing: any computer, no sign-in; it gets only what the room may see, any officer unpairs it, and it stops with the event", async ({ page, browser }, testInfo) => {
  const { event } = await eventNight("Pairing Night", ["Zelda Secretlast", "Yara Hiddenname"]);
  await rpc("set_event_team_count", { p_event_id: event.id, p_count: 2 });
  await rpc("shuffle_event_teams", { p_event_id: event.id });
  const { error } = await admin.from("event_teams").update({ url: "https://www.roblox.com/share?code=SECRETSERVER&type=Server" }).eq("event_id", event.id);
  expect(error).toBeNull();

  const screen = await another(browser, page);
  await screen.setViewportSize(PROJECTOR);
  const replies: string[] = [];
  screen.on("response", async (r) => {
    if (r.url().includes("/projector/screen")) replies.push(await r.text().catch(() => ""));
  });
  await screen.goto("/projector");
  const tiles = screen.getByTestId("pairing");
  await expect(tiles.getByRole("heading", { name: "Pair this screen" })).toBeVisible();
  await expect.poll(() => replies.some((r) => r.includes('"waiting"'))).toBe(true);
  const code = () => (JSON.parse(replies.findLast((r) => r.includes('"waiting"'))!) as { code: string }).code;
  await expectAccessible(screen, "pairing code");
  await oneScreen(screen);
  await screen.screenshot({ path: testInfo.outputPath("pairing-code.png") });
  // Its key is out of the page's reach, and no one is signed in.
  expect(await screen.evaluate(() => document.cookie)).toBe("");
  const cookie = (await screen.context().cookies()).find((c) => c.name === "projector_screen")!;
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Strict", path: "/projector" });

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=teams`);
  await bar(page).getByRole("button", { name: "Projector" }).click();
  const dialog = page.getByRole("dialog", { name: "Projector" });
  await dialog.getByLabel("Or pair another computer").fill("QQQQQQ");
  await dialog.getByRole("button", { name: "Pair", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("doesn't match a screen");
  await expect(dialog.getByLabel("Or pair another computer")).toBeFocused();
  // Said once, in the dialog, and gone after closing it.
  await expect(page.getByText("doesn't match a screen")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.getByText("doesn't match a screen")).toHaveCount(0);
  await bar(page).getByRole("button", { name: "Projector" }).click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  const used = code();
  await dialog.getByLabel("Or pair another computer").fill(used);
  await dialog.getByRole("button", { name: "Pair", exact: true }).click();
  await expect(dialog.getByRole("list", { name: "Paired screens" })).toContainText("Screen 1");
  await expect(dialog.getByRole("status")).toContainText("Screen paired");
  await expect(view(screen)).toHaveAttribute("data-view", "idle");
  await expect(screen.getByRole("heading", { name: "Pairing Night" })).toBeVisible();
  await expectAccessible(page, "projector dialog");
  await page.screenshot({ path: testInfo.outputPath("projector-dialog.png") });
  // The code worked once.
  await dialog.getByLabel("Or pair another computer").fill(used);
  await dialog.getByRole("button", { name: "Pair", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("doesn't match a screen");
  await dialog.getByRole("button", { name: "Close" }).click();

  // It follows the officer. Names are "First L.", in the page and in everything it was sent.
  await page.getByRole("button", { name: "Show on projector teams" }).click();
  await expect(view(screen)).toHaveAttribute("data-view", "teams");
  await expect(screen.getByText("Zelda S.")).toBeVisible();
  const everything = replies.join("\n") + (await screen.content());
  expect(everything).not.toMatch(/Secretlast|Hiddenname|@umich|SECRETSERVER/);
  // It can't reach anything else: the officer pages still ask for a sign-in.
  await screen.goto(`/officer/events/${event.id}`);
  await expect(screen).toHaveURL(/\/login/);
  await screen.goto("/projector"); // reloaded: still paired
  await expect(view(screen)).toHaveAttribute("data-view", "teams");

  // Another officer unpairs it: a new code, and nothing of the event.
  const other = await another(browser, page, SEEDED.owner, `/officer/events/${event.id}`);
  await bar(other).getByRole("button", { name: "Projector", exact: true }).click();
  await other.getByRole("dialog", { name: "Projector" }).getByRole("button", { name: "Unpair screen 1" }).click();
  await expect(screen.getByRole("heading", { name: "Pair this screen" })).toBeVisible();
  expect(code()).not.toBe(used);

  // Paired again; then the event ends: thanks, unpaired, a new code.
  await other.getByLabel("Or pair another computer").fill(code().toLowerCase());
  await other.getByRole("button", { name: "Pair", exact: true }).click();
  await expect(view(screen)).toHaveAttribute("data-view", "teams");
  await admin.from("events").update({ starts_at: new Date(Date.now() - 7200_000).toISOString(), ends_at: new Date(Date.now() - 1000).toISOString() }).eq("id", event.id);
  await expect(screen.getByRole("heading", { name: "Thanks for coming!" })).toBeVisible({ timeout: 10_000 });
  await expect(tiles).toContainText("enter this code", { timeout: 10_000 });
  await screen.screenshot({ path: testInfo.outputPath("thanks.png") });
  await screen.context().close();
  await other.context().close();
});

test("a raffle spun from an officer's screen: the wheel turns on the projector, and the winner shows there first", async ({ page }, testInfo) => {
  const { event } = await eventNight("Raffle Projector Night");
  await rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Robux card" });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=raffle`);
  const projector = await page.context().newPage();
  await projector.setViewportSize(PROJECTOR);
  await projector.goto(`/officer/events/${event.id}/projector`);
  await expect(bar(page)).toContainText("Projector: Check-in QR", { timeout: 15_000 });
  await page.getByRole("button", { name: "Show on projector Robux card" }).click();
  await expect(view(projector)).toHaveAttribute("data-view", "raffle");
  await expect(projector.getByText("4 in the draw")).toBeVisible();
  await page.getByRole("button", { name: "Spin", exact: true }).click();
  await expect(page.getByText("Spinning on the projector…")).toBeVisible();
  const winner = projector.getByTestId("projector-winner");
  await expect(winner).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Winner:")).toBeHidden(); // the room first
  await projector.screenshot({ path: testInfo.outputPath("projector-winner.png") });
  await expect(page.getByText("Winner:")).toBeVisible({ timeout: 15_000 });
  const { data: draw } = await admin.from("raffle_draws").select("id, winner_user_id, shown_at, raffle_wheels!inner(event_id)").eq("raffle_wheels.event_id", event.id).single();
  const { data: who } = await admin.from("profiles").select("full_name").eq("id", draw!.winner_user_id).single();
  const [first, last] = who!.full_name.split(" ");
  await expect(winner).toContainText(`${first} ${last[0]}.`);
  await expect.poll(async () => (await admin.from("raffle_draws").select("shown_at").eq("id", draw!.id).single()).data!.shown_at).not.toBeNull();

  // The full name: this screen only. Reloading the projector doesn't spin it again.
  await page.getByRole("button", { name: /^Full name/ }).click();
  await expect(page.getByText(who!.full_name).first()).toBeVisible();
  await expect(projector.getByText(who!.full_name)).toHaveCount(0);
  await projector.reload();
  await expect(winner).toBeVisible({ timeout: 3000 });
  // Not here: off the wheel, and someone else.
  await page.getByRole("button", { name: "Not here? Draw again" }).click();
  await expect(projector.getByText("Spinning…")).toBeVisible();
  await expect(winner).toBeVisible({ timeout: 15_000 });
  await expect(winner).not.toContainText(`${first} ${last[0]}.`);
  await expect(projector.getByText("3 in the draw")).toBeVisible();
});

test("the roll call, the count switch, and who may open it", async ({ page, browser }) => {
  const { event } = await eventNight("Roll Call Night");
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=teams`);
  const projector = await page.context().newPage();
  await projector.setViewportSize(PROJECTOR);
  await projector.goto(`/officer/events/${event.id}/projector`);
  await expect(projector.getByText("4", { exact: true })).toBeVisible();
  await bar(page).getByRole("button", { name: "Projector", exact: true }).click();
  await page.getByRole("switch", { name: "Show how many are checked in" }).click();
  await expect(projector.getByText("4", { exact: true })).toHaveCount(0);
  await page.getByRole("dialog", { name: "Projector" }).getByRole("button", { name: "Close" }).click();

  await rpc("start_roll_call", { p_event_id: event.id, p_minutes: 3 });
  await page.getByRole("button", { name: "Show on projector roll call" }).click();
  await expect(projector.getByRole("heading", { name: /Tap “I’m here” on your phone/ })).toBeVisible();
  await expect(projector.getByText(/left$/)).toBeVisible();
  for (const n of ["Ada", "Ben", "Cleo", "Dev"]) await expect(projector.getByText(n)).toHaveCount(0);
  await oneScreen(projector);

  // Members and signed-out people can't open it.
  const member = await another(browser, page, SEEDED.member, `/officer/events/${event.id}/projector`);
  await expect(member.getByText(/officers only/i).first()).toBeVisible();
  await expect(view(member)).toHaveCount(0);
  const visitor = await another(browser, page);
  await visitor.goto(`/officer/events/${event.id}/projector`);
  await expect(visitor).toHaveURL(/\/login/);
  await member.context().close();
  await visitor.context().close();
});

/** A wheel on a paired screen, people with phones that get notifications, and an officer on the Raffle tab. */
async function pairedRaffle(page: Page, browser: Browser, title: string) {
  const { event } = await eventNight(title, []);
  const people = new Map<string, Device>();
  for (const fullName of ["Ada Lovelace", "Ben Okafor", "Cleo Park", "Dev Shah"]) {
    const user = await createUser({ fullName });
    expect(await checkInAs(user, event.code)).toBe("ok");
    const d = device();
    await register(user, d);
    people.set(user.id, d);
  }
  await rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Robux card" });
  const { data: wheel } = await admin.from("raffle_wheels").select("id").eq("event_id", event.id).single();
  const screen = await another(browser, page);
  await screen.setViewportSize(PROJECTOR);
  const reply = screen.waitForResponse((r) => r.url().endsWith("/projector/screen") && r.ok());
  await screen.goto("/projector");
  await rpc("pair_projector_screen", { p_event_id: event.id, p_code: ((await (await reply).json()) as { code: string }).code });
  await rpc("set_projector", { p_event_id: event.id, p_view: "raffle", p_item_id: wheel!.id });
  await expect(view(screen)).toHaveAttribute("data-view", "raffle");
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=raffle`);
  const draws = async () =>
    (await admin.from("raffle_draws").select("id, winner_user_id, status, shown_at, notified_at").eq("wheel_id", wheel!.id).order("drawn_at")).data!;
  /** Titles of the "You won" notifications this person's phone got. */
  const won = async (userId: string) => {
    const d = people.get(userId)!;
    return (await to(d)).map((r) => open(d, r).title).filter((t) => /you won/i.test(t));
  };
  return { event, screen, draws, won };
}

test("raffle on a paired screen: two spins in a row are two winners, and each gets “You won” once", async ({ page, browser }) => {
  const { screen, draws, won } = await pairedRaffle(page, browser, "Paired Raffle Night");
  const winner = screen.getByTestId("projector-winner");
  await page.getByRole("button", { name: "Spin", exact: true }).click();
  await expect(winner).toBeVisible({ timeout: 15_000 });
  // The screen can't say the wheel has stopped, so the officer's does.
  await expect(page.getByText("Winner:")).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await draws())[0].shown_at).not.toBeNull();
  const first = (await draws())[0].winner_user_id;
  const firstName = await winner.innerText();
  expect(await won(first)).toEqual([]); // still time for "Not here?"

  await page.getByRole("button", { name: "Spin again" }).click();
  await expect(screen.getByText("Spinning…")).toBeVisible();
  await expect.poll(() => won(first)).toHaveLength(1);
  await expect(winner).toBeVisible({ timeout: 15_000 });
  expect(await winner.innerText()).not.toBe(firstName);
  const two = await draws();
  expect(two.map((d) => d.status)).toEqual(["won", "won"]);
  expect(two[1].winner_user_id).not.toBe(first);

  // Leaving the wheel tells the last one.
  await expect(page.getByText("Winner:")).toBeVisible({ timeout: 15_000 });
  await bar(page).getByRole("button", { name: "Back to QR" }).click();
  await expect.poll(() => won(two[1].winner_user_id)).toHaveLength(1);
  expect(await won(first)).toHaveLength(1);
  await screen.context().close();
});

test("raffle on a paired screen: the phone that spun is gone and another officer's screen is behind: still two winners", async ({ page, browser }) => {
  const { event, screen, draws, won } = await pairedRaffle(page, browser, "Locked Phone Night");
  const winner = screen.getByTestId("projector-winner");
  // The other officer's screen stops hearing about the projector before the first spin.
  const other = await another(browser, page, SEEDED.owner, `/officer/events/${event.id}?tab=raffle`);
  await expect(other.getByRole("button", { name: "Spin", exact: true })).toBeEnabled();
  const behind = await rpc("projector_status", { p_event_id: event.id });
  await other.route(/rpc\/projector_status/, (r) => r.fulfill({ json: behind }));
  await page.getByRole("button", { name: "Spin", exact: true }).click();
  await expect(screen.getByText("Spinning…")).toBeVisible();
  await page.goto("about:blank"); // locked before the wheel stops
  await expect(winner).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(3000);
  const [one] = await draws();
  expect(one.shown_at).toBeNull(); // nobody has said so yet

  await other.getByRole("button", { name: "Spin", exact: true }).click();
  await expect.poll(async () => (await draws()).length).toBe(2);
  const two = await draws();
  expect(two[1].winner_user_id).not.toBe(one.winner_user_id);
  await expect.poll(() => won(one.winner_user_id)).toHaveLength(1);
  await other.context().close();
  await screen.context().close();
});

test("the last spin of the night: nobody touches anything, and the winner still hears, once; not if they weren't here", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { event, screen, draws, won } = await pairedRaffle(page, browser, "Last Spin Night");
  const winner = screen.getByTestId("projector-winner");
  const pastDue = async (id: string) => {
    // As if 2 minutes had passed since the wheel stopped.
    expect((await admin.from("raffle_draws").update({ shown_at: new Date(Date.now() - 121_000).toISOString() }).eq("id", id)).error).toBeNull();
  };
  await page.getByRole("button", { name: "Spin", exact: true }).click();
  await expect(winner).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Winner:")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Not here? Draw again" }).click();
  await expect.poll(async () => (await draws()).length).toBe(2);
  const [gone, last] = await draws();
  expect([gone.status, last.status]).toEqual(["skipped", "won"]);
  await expect(winner).toBeVisible({ timeout: 15_000 });

  // Every screen is closed: only the server is left.
  await page.goto("about:blank");
  await screen.context().close();
  expect(await won(last.winner_user_id)).toEqual([]);
  await pastDue(gone.id);
  await pastDue(last.id);
  await expect.poll(() => won(last.winner_user_id), { timeout: 40_000 }).toHaveLength(1);
  const after = await draws();
  expect(after[1].notified_at).not.toBeNull();
  expect(after[0].notified_at).toBeNull();
  expect(await won(gone.winner_user_id)).toEqual([]);

  // The event ends right after a spin: told then, not 2 minutes later.
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=remote`);
  await page.context().newPage().then((p) => p.goto(`/officer/events/${event.id}/projector`));
  const spin = page.getByTestId("remote").getByRole("button", { name: /^Spin/ });
  await expect(spin).toBeEnabled({ timeout: 20_000 });
  await spin.click();
  await expect.poll(async () => (await draws()).length).toBe(3);
  await expect.poll(async () => (await draws())[2].shown_at, { timeout: 25_000 }).not.toBeNull();
  const third = (await draws())[2];
  await page.goto("about:blank");
  await admin.from("events").update({ starts_at: new Date(Date.now() - 7200_000).toISOString(), ends_at: new Date().toISOString() }).eq("id", event.id);
  // Stopped just before that end.
  await admin.from("raffle_draws").update({ shown_at: new Date(Date.now() - 10_000).toISOString() }).eq("id", third.id);
  await expect.poll(() => won(third.winner_user_id), { timeout: 40_000 }).toHaveLength(1);
  expect(await won(last.winner_user_id)).toHaveLength(1);
});

test.afterAll(async () => {
  await admin.from("push_subscriptions").delete().like("endpoint", `${PUSH_BASE}/e2e-%`);
});
