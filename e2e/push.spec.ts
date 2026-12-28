// 13. Push notifications (opt-in): the profile settings for this device, "game
//     link is live" to checked-in members who want it (never the link itself),
//     the daily event reminders (once per event), expired devices cleaned up,
//     and who may save a device. A local mock push service (e2e/mock-push.mjs)
//     stands in for Apple/Google/Mozilla: the test decrypts what it receives like a phone would.
import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { admin, checkInAs, clientAs, createEvent, createUser, localSql, rsvpAs, SEEDED, updateEvent, userByUniqname } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, signIn, test } from "./support/fixtures";
import { device, open, PUSH_BASE, register, to, type Device } from "./support/push";

test.afterAll(async () => {
  // Later reminder runs would try these devices again.
  await admin.from("push_subscriptions").delete().like("endpoint", `${PUSH_BASE}/e2e-%`);
});

async function postLink(officer: Page, url: string, label?: string) {
  await officer.getByRole("button", { name: /^(Post a link|Add a server)$/ }).click();
  await officer.getByLabel("Roblox private server link").fill(url);
  if (label) await officer.getByLabel(/^Label/).fill(label);
  await officer.getByRole("button", { name: "Add server" }).click();
  await expect(officer.getByText(/Game link is live|servers live/)).toBeVisible();
  await expect(officer.getByRole("button", { name: "Add server" })).toHaveCount(0);
}

const LINK = "https://www.roblox.com/share?code=e2epush111&type=Server";

test("game link is live: a push to checked-in members who want it, without the link; expired devices are removed", async ({ page }) => {
  const event = await createEvent({ open: true, title: "Push Test Night" });
  const [wants, optedOut, notHere, gone] = await Promise.all([createUser(), createUser(), createUser(), createUser()]);
  for (const u of [wants, optedOut, gone]) expect(await checkInAs(u, event.code)).toBe("ok");
  const officer = await userByUniqname(SEEDED.officer);
  expect(await checkInAs(officer, event.code)).toBe("ok");
  const d = { wants: device(), optedOut: device(), notHere: device(), gone: device("gone"), officer: device() };
  await register(wants, d.wants);
  await register(optedOut, d.optedOut, { game_links: false });
  await register(notHere, d.notHere);
  await register(gone, d.gone);
  await register(officer, d.officer); // the one posting it doesn't need telling

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=checkin`);
  await postLink(page, LINK, "Server 1");

  await expect.poll(async () => (await to(d.wants)).length).toBe(1);
  const msg = open(d.wants, (await to(d.wants))[0]);
  expect(msg).toEqual({
    title: "The game link is live",
    body: "“Server 1” for Push Test Night is up. Tap to join.",
    url: "/play",
    tag: `game-${event.id}`,
  });
  expect((await to(d.wants))[0].headers["urgency"]).toBe("high");
  expect((await to(d.wants))[0].body.includes(Buffer.from("e2epush111"))).toBe(false);

  // The expired device was tried, answered 410, and is gone from the database.
  await expect.poll(async () => (await to(d.gone)).length).toBe(1);
  await expect
    .poll(async () => (await admin.from("push_subscriptions").select("id").eq("endpoint", d.gone.endpoint)).data?.length)
    .toBe(0);
  expect((await to(d.optedOut))).toEqual([]);
  expect((await to(d.notHere))).toEqual([]);
  expect((await to(d.officer))).toEqual([]);

  // A second server: no new push (only the first server going live notifies).
  await postLink(page, LINK.replace("111", "222"), "Server 2");
  await expect(page.getByText("2 servers live")).toBeVisible();
  await page.waitForTimeout(1500);
  expect((await to(d.wants)).length).toBe(1);
});

test("a link posted before the event starts sends nothing (members can't open it yet)", async ({ page }) => {
  const event = await createEvent({ open: true, startMin: 60, endMin: 180 });
  const member = await createUser();
  expect(await checkInAs(member, event.code)).toBe("ok");
  const d = device();
  await register(member, d);
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=checkin`);
  await postLink(page, LINK);
  await page.waitForTimeout(1500);
  expect((await to(d))).toEqual([]);
});

test("event reminders: the daily cron reminds those who want it, once per event", async ({ request }) => {
  const soon = await createEvent({ title: "Reminder Soon Night", startMin: 180, endMin: 300, location: "BBB 1670" });
  const later = await createEvent({ title: "Reminder Later Night", startMin: 30 * 60, endMin: 32 * 60 });
  const [wants, optedOut] = await Promise.all([createUser(), createUser()]);
  const d = { wants: device(), optedOut: device() };
  await register(wants, d.wants);
  await register(optedOut, d.optedOut, { event_reminders: false });
  const cron = { Authorization: `Bearer ${process.env.CRON_SECRET}` };

  expect((await request.get("/api/cron/reminders")).status()).toBe(401);
  expect((await request.get("/api/cron/reminders", { headers: { Authorization: "Bearer wrong" } })).status()).toBe(401);

  const first = await request.get("/api/cron/reminders", { headers: cron });
  expect(first.status()).toBe(200);
  expect(await first.json()).toMatchObject({ ok: true });
  const titles = async () => (await to(d.wants)).map((r) => open(d.wants, r).title);
  // "Today" (or "Tomorrow" when the test runs late in the evening, club time).
  await expect.poll(async () => (await titles()).some((t) => /^(Today|Tomorrow): Reminder Soon Night$/.test(t))).toBe(true);
  const soonMsg = (await to(d.wants)).map((r) => open(d.wants, r)).find((m) => m.title.endsWith("Reminder Soon Night"))!;
  expect(soonMsg.url).toBe(`/events/${soon.id}`);
  expect(soonMsg.body).toMatch(/^\d{1,2}:\d{2} [AP]M · BBB 1670\. Tap for details\.$/);
  expect((await titles()).some((t) => t.includes(later.title))).toBe(false); // more than a day away
  expect((await to(d.optedOut))).toEqual([]);

  // Again (a retried cron): nothing new.
  const count = (await to(d.wants)).length;
  expect((await request.get("/api/cron/reminders", { headers: cron })).status()).toBe(200);
  await new Promise((r) => setTimeout(r, 500));
  expect((await to(d.wants)).length).toBe(count);
  expect((await titles()).filter((t) => t.endsWith("Reminder Soon Night"))).toHaveLength(1);
});

test("RSVP'd: the day before and an hour before, instead of the daily one", async ({ request }) => {
  const tag = randomUUID().slice(0, 6);
  const [tomorrow, soon, cancelled] = await Promise.all([
    createEvent({ title: `Tomorrow ${tag}`, startMin: 23 * 60, endMin: 25 * 60 }),
    createEvent({ title: `Soon ${tag}`, startMin: 40, endMin: 100 }),
    createEvent({ title: `Cancelled ${tag}`, startMin: 40, endMin: 100 }),
  ]);
  const [going, notGoing, optedOut, late] = await Promise.all([createUser(), createUser(), createUser(), createUser()]);
  const d = { going: device(), notGoing: device(), optedOut: device(), late: device() };
  await Promise.all([register(going, d.going), register(notGoing, d.notGoing), register(optedOut, d.optedOut, { event_reminders: false }), register(late, d.late)]);
  for (const e of [tomorrow, soon, cancelled]) await Promise.all([rsvpAs(going, e.id), rsvpAs(optedOut, e.id)]);
  await updateEvent(cancelled.id, { state: "cancelled" });
  const got = async (who: Device) => (await to(who)).map((r) => ({ ...open(who, r), urgency: r.headers["urgency"], ttl: Number(r.headers["ttl"]) })).filter((m) => m.title.endsWith(tag));
  const titles = async (who: Device) => (await got(who)).map((m) => m.title).sort();

  // The daily one: only the people who haven't RSVP'd.
  expect((await request.get("/api/cron/reminders", { headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` } })).status()).toBe(200);
  expect(await titles(d.notGoing)).toEqual([expect.stringMatching(/^(Today|Tomorrow): Soon/), expect.stringMatching(/^(Today|Tomorrow): Tomorrow/)]);
  expect(await titles(d.late)).toHaveLength(2);
  expect(await titles(d.going)).toEqual([]);
  // This one RSVPs after getting it: no day-before one on top.
  await Promise.all([rsvpAs(late, tomorrow.id), rsvpAs(late, soon.id)]);

  // Without a code the database accepts, nothing is claimed or sent.
  const call = (authorization?: string) => request.post("/api/cron/rsvp-reminders", { headers: authorization ? { Authorization: authorization } : {} });
  const old = localSql("insert into private.reminder_calls (created_at) values (now() - interval '11 minutes') returning code");
  for (const bad of [undefined, "Bearer wrong", `Bearer ${process.env.CRON_SECRET}`, `Bearer ${randomUUID()}`, `Bearer ${old}`]) {
    const r = await call(bad);
    expect(r.status(), String(bad)).toBe(401);
    expect(await r.json()).toEqual({ ok: false });
  }
  expect((await request.get("/api/cron/rsvp-reminders")).status()).toBe(405);
  expect((await admin.from("rsvp_reminders_sent").select("kind").in("event_id", [tomorrow.id, soon.id])).data).toEqual([]);
  expect(await titles(d.going)).toEqual([]);

  // As the database calls it.
  const newCode = () => localSql("insert into private.reminder_calls default values returning code");
  const code = newCode();
  const first = await call(`Bearer ${code}`);
  expect(first.status()).toBe(200);
  expect(await first.json()).toMatchObject({ ok: true });
  expect(await titles(d.going)).toEqual([`Starting soon: Soon ${tag}`, expect.stringMatching(/^(Today|Tomorrow): Tomorrow/)]);
  const hour = (await got(d.going)).find((m) => m.title.startsWith("Starting soon"))!;
  expect(hour).toMatchObject({ url: `/events/${soon.id}`, tag: `reminder-${soon.id}`, urgency: "high", body: expect.stringMatching(/^\d{1,2}:\d{2} [AP]M · BBB 1670\. Tap for details\.$/) });
  expect(hour.ttl).toBeLessThanOrEqual(40 * 60); // never delivered once it has started
  expect(await titles(d.late)).toHaveLength(3); // the two daily ones, and "starting soon"
  expect(await titles(d.notGoing)).toHaveLength(2);
  expect(await titles(d.optedOut)).toEqual([]);

  // The same code again: refused. A new one: nothing left to send.
  expect((await call(`Bearer ${code}`)).status()).toBe(401);
  expect((await call(`Bearer ${newCode()}`)).status()).toBe(200);
  expect(await titles(d.going)).toHaveLength(2);
});

/**
 * Stands in for the browser's push service: subscribe() gives a device on the
 * mock, and notifications are allowed (headless Chromium can't show them).
 */
async function fakePushManager(page: Page, d: Device) {
  await page.addInitScript(
    ({ endpoint, p256dh, auth }) => {
      Object.defineProperty(Notification, "permission", { get: () => "granted", configurable: true });
      Notification.requestPermission = async () => "granted";
      const KEY = "e2e-fake-push";
      const make = (applicationServerKey: ArrayBuffer) => ({
        endpoint,
        options: { applicationServerKey, userVisibleOnly: true },
        toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh, auth } }),
        unsubscribe: async () => {
          localStorage.removeItem(KEY);
          return true;
        },
      });
      const saved = () => {
        const v = localStorage.getItem(KEY);
        return v ? make(new Uint8Array(JSON.parse(v)).buffer) : null;
      };
      PushManager.prototype.getSubscription = async function () {
        return saved() as unknown as PushSubscription;
      };
      PushManager.prototype.subscribe = async function (opts?: PushSubscriptionOptionsInit) {
        const key = new Uint8Array(opts!.applicationServerKey as ArrayBuffer);
        localStorage.setItem(KEY, JSON.stringify([...key]));
        return saved() as unknown as PushSubscription;
      };
    },
    { endpoint: d.endpoint, p256dh: d.p256dh, auth: d.auth },
  );
}

const rowFor = async (d: Device) =>
  (await admin.from("push_subscriptions").select("user_id, event_reminders, game_links").eq("endpoint", d.endpoint).maybeSingle()).data;

test("profile: turn notifications on for this device, choose what, turn off; signing out turns them off", async ({ page }, testInfo) => {
  const member = await createUser();
  const d = device();
  await fakePushManager(page, d);
  await signIn(page, member, "/profile");
  const section = page.getByRole("region", { name: "Notifications" });
  await expect(section.getByText("Get a notification on this device for:")).toBeVisible();

  // Choose before turning on: reminders only.
  await section.getByRole("switch", { name: /Game link is live/ }).uncheck({ force: true });
  await section.getByRole("button", { name: "Turn on notifications" }).click();
  await expect(section.getByText("On for this device. Choose what you get:")).toBeVisible();
  expect(await rowFor(d)).toEqual({ user_id: member.id, event_reminders: true, game_links: false });

  // Change it: saved straight away, and still that way after a reload.
  await section.getByRole("switch", { name: /Game link is live/ }).check({ force: true });
  await expect(section.getByText("Saved.")).toBeVisible();
  expect(await rowFor(d)).toEqual({ user_id: member.id, event_reminders: true, game_links: true });
  await page.reload();
  await expect(section.getByRole("switch", { name: /Game link is live/ })).toBeChecked();
  await expect(section.getByRole("switch", { name: /Event reminders/ })).toBeChecked();

  await expect(section.getByText("If you RSVP, you get one the day before and one an hour before instead.")).toBeVisible();
  await expectAccessible(page);
  await expectLayoutOk(page);
  if (process.env.SHOTS) {
    const dir = "design/exports/smart-reminders";
    mkdirSync(dir, { recursive: true });
    const size = testInfo.project.name === "desktop" ? "desktop" : "phone";
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${dir}/profile-${size}.png` });
    await page.goto("/privacy");
    await page.getByText("we use your RSVPs to choose").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${dir}/privacy-${size}.png` });
    await page.goto("/profile");
  }

  await section.getByRole("button", { name: "Turn off on this device" }).click();
  await expect(section.getByRole("button", { name: "Turn on notifications" })).toBeVisible();
  expect(await rowFor(d)).toBeNull();

  // On again, then sign out: the device is removed with it.
  await section.getByRole("button", { name: "Turn on notifications" }).click();
  await expect(section.getByText("On for this device. Choose what you get:")).toBeVisible();
  expect(await rowFor(d)).not.toBeNull();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(await rowFor(d)).toBeNull();
});

test("a device that changes hands moves to whoever turned notifications on there", async ({ page }) => {
  const [first, second] = await Promise.all([createUser(), createUser()]);
  const d = device();
  await register(first, d);
  await fakePushManager(page, d);
  await signIn(page, second, "/profile");
  const section = page.getByRole("region", { name: "Notifications" });
  // Not the second member's device yet, so it shows as off for them.
  await section.getByRole("button", { name: "Turn on notifications" }).click();
  await expect(section.getByText("On for this device. Choose what you get:")).toBeVisible();
  expect((await rowFor(d))?.user_id).toBe(second.id);
});

test("saving devices: only your own, only from this site, only real push services", async ({ page, request }) => {
  const member = await createUser();
  const other = await createUser();
  const theirs = device();
  await register(other, theirs);

  // Through the database (RLS): can't see or add others' devices, can't insert directly.
  const c = await clientAs(member);
  expect((await c.from("push_subscriptions").select("id")).data).toEqual([]);
  const mine = device();
  expect((await c.from("push_subscriptions").insert({ user_id: member.id, endpoint: mine.endpoint, p256dh: mine.p256dh, auth: mine.auth })).error).not.toBeNull();
  expect((await c.from("push_subscriptions").update({ game_links: false }).eq("endpoint", theirs.endpoint).select("id")).data).toEqual([]);
  expect((await c.from("push_subscriptions").delete().eq("endpoint", theirs.endpoint).select("id")).data).toEqual([]);
  expect(await rowFor(theirs)).toEqual({ user_id: other.id, event_reminders: true, game_links: true });

  // The service worker's re-subscribe endpoint.
  const body = (sub: unknown) => ({ subscription: sub, replaces: null });
  const json = (d: Device) => ({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } });
  expect((await request.post("/api/push/subscription", { data: body(json(mine)), headers: { Origin: "https://evil.example" } })).status()).toBe(403);
  expect((await request.post("/api/push/subscription", { data: body(json(mine)), headers: { Origin: "http://localhost:3200" } })).status()).toBe(401);

  await signIn(page, member, "/profile");
  const post = (data: unknown, headers: Record<string, string> = { Origin: "http://localhost:3200" }) =>
    page.request.post("/api/push/subscription", { data, headers });
  // Not JSON (what another site's form could send): refused.
  expect(
    (await page.request.post("/api/push/subscription", { form: { subscription: "x" }, headers: { Origin: "http://localhost:3200" } })).status(),
  ).toBe(403);
  // Somewhere that isn't a push service: refused, nothing saved.
  const evil = { endpoint: "https://evil.example/collect", keys: { p256dh: mine.p256dh, auth: mine.auth } };
  expect((await post(body(evil))).status()).toBe(400);
  expect((await admin.from("push_subscriptions").select("id").eq("endpoint", evil.endpoint)).data).toEqual([]);
  // A real one, replacing a rotated one: the old one's settings carry over.
  const old = device();
  await register(member, old, { event_reminders: false });
  expect((await post({ subscription: json(mine), replaces: old.endpoint })).status()).toBe(200);
  expect(await rowFor(old)).toBeNull();
  expect(await rowFor(mine)).toEqual({ user_id: member.id, event_reminders: false, game_links: true });
});

test("raffle: “You won …” goes out at the next draw or when the view closes, only if the draw still stands", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "projector screen: desktop");
  const event = await createEvent({ open: true, title: "Push Raffle Night" });
  const people = await Promise.all(["Pia", "Quinn", "Rosa"].map((first) => createUser({ fullName: `${first} Pushkin` })));
  const devices = new Map<string, Device>();
  for (const u of people) {
    expect(await checkInAs(u, event.code)).toBe("ok");
    const d = device();
    await register(u, d);
    devices.set(`${u.fullName.split(" ")[0]} P.`, d);
  }
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  const { data: wheelId } = await officer.rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Robux gift card" });
  const titles = async (d: Device) => (await to(d)).map((r) => open(d, r).title);

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/raffle/${wheelId}`);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const winner = page.getByRole("button", { name: /^(Pia|Quinn|Rosa) P\.$/ });

  // 1st draw, then "not here": skipped, so never told.
  await page.getByRole("button", { name: "Spin", exact: true }).click();
  await expect(winner).toBeVisible();
  const first = (await winner.textContent())!;
  const skipped = devices.get(first)!;
  await page.getByRole("button", { name: "Not here? Draw again" }).click();
  await expect(winner).not.toHaveText(first);
  const second = (await winner.textContent())!;
  expect(devices.get(second)).not.toBe(skipped);
  await page.waitForTimeout(1000);
  expect(await to(devices.get(second)!)).toEqual([]); // not until the next draw or the view closes

  // The next draw: the 2nd winner's push goes out (not the new winner's yet).
  await page.getByRole("button", { name: "Spin again" }).click();
  await expect(winner).not.toHaveText(second);
  const third = (await winner.textContent())!;
  await expect.poll(() => titles(devices.get(second)!)).toEqual(["You won Robux gift card at Push Raffle Night!"]);
  const msg = open(devices.get(second)!, (await to(devices.get(second)!))[0]);
  expect(msg).toEqual({
    title: "You won Robux gift card at Push Raffle Night!",
    body: "Congrats! Find an officer to claim your prize.",
    url: `/events/${event.id}`,
    tag: expect.stringMatching(/^raffle-[0-9a-f-]{36}$/),
  });
  expect(JSON.stringify(msg)).not.toMatch(/Pushkin|Pia|Quinn|Rosa|umich/);
  await page.waitForTimeout(1000);
  expect(await to(devices.get(third)!)).toEqual([]);

  // Closing the view: the 3rd winner's push. Each win is sent once; the skipped draw never.
  await page.getByRole("link", { name: "Exit" }).click();
  await expect.poll(() => titles(devices.get(third)!)).toEqual(["You won Robux gift card at Push Raffle Night!"]);
  await page.goto(`/officer/events/${event.id}/raffle/${wheelId}`);
  await page.goto(`/officer/events/${event.id}`);
  await page.waitForTimeout(1000);
  expect(await titles(devices.get(second)!)).toHaveLength(1);
  expect(await titles(devices.get(third)!)).toHaveLength(1);
  // The skipped member is never drawn again on this wheel, so never told.
  expect(third).not.toBe(first);
  expect(await to(skipped)).toEqual([]);
});

test("raffle: a winner nobody has seen isn't told until they're shown", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "projector screen: desktop");
  const event = await createEvent({ open: true, title: "Unseen Night" });
  const member = await createUser({ fullName: "Uma Seen" });
  expect(await checkInAs(member, event.code)).toBe("ok");
  const phone = device();
  await register(member, phone);
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  const { data: wheelId } = await officer.rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Mug" });
  // Drawn, but the projector never got the answer.
  expect((await officer.rpc("spin_raffle_wheel", { p_wheel_id: wheelId })).error).toBeNull();

  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/raffle/${wheelId}`);
  await expect(page.getByRole("button", { name: "Show winner" })).toBeVisible();
  const closed = page.waitForResponse((r) => r.url().endsWith("/close"));
  await page.getByRole("link", { name: "Exit" }).click();
  expect((await closed).status()).toBe(204);
  await page.waitForTimeout(1000);
  expect(await to(phone)).toEqual([]);

  await page.goto(`/officer/events/${event.id}/raffle/${wheelId}`);
  await page.getByRole("button", { name: "Show winner" }).click();
  await expect(page.getByRole("button", { name: "Uma S." })).toBeVisible();
  await page.getByRole("link", { name: "Exit" }).click();
  await expect.poll(async () => (await to(phone)).map((r) => open(phone, r).title)).toEqual(["You won Mug at Unseen Night!"]);
});

test("a cancelled event sends no game link or team notifications", async ({ page }) => {
  const event = await createEvent({ open: true, title: "Cancelled Push Night" });
  const member = await createUser();
  expect(await checkInAs(member, event.code)).toBe("ok");
  const phone = device();
  await register(member, phone);
  await updateEvent(event.id, { state: "cancelled" });

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=checkin`);
  await postLink(page, LINK.replace("111", "333"), "Server 1");
  await page.goto(`/officer/events/${event.id}?tab=teams`);
  const panel = page.getByRole("region", { name: "Teams" });
  await panel.getByLabel("Number of teams").selectOption("2");
  await panel.getByRole("button", { name: "Set up teams" }).click();
  await panel.getByRole("button", { name: "Randomly assign" }).click();
  await expect(panel.getByRole("status")).toHaveText("Teams assigned and locked.");
  await page.waitForTimeout(2000);
  expect(await to(phone)).toEqual([]);
});
