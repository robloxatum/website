// 42. The event remote: one screen on an officer's phone that runs the
//     projector. And "You won!" on the winner's own phone.
import type { Browser, Page } from "@playwright/test";
import { admin, checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname } from "./support/db";
import { expect, expectAccessible, expectLayoutOk, signIn, test } from "./support/fixtures";

const rpc = async (fn: string, args: Record<string, unknown>) => {
  const { data, error } = await (await clientAs(await userByUniqname(SEEDED.officer))).rpc(fn, args);
  expect(error, fn).toBeNull();
  return data;
};
const view = (p: Page) => p.getByTestId("projector-view");
const now = (p: Page) => p.getByTestId("remote-now");

async function another(browser: Browser, page: Page, user: string, path: string) {
  const p = await (await browser.newContext({ viewport: page.viewportSize()! })).newPage();
  await signIn(p, user, path);
  return p;
}

test("the remote runs the projector: QR, a poll opened and closed, a question, the roll call", async ({ page }, testInfo) => {
  const event = await createEvent({ open: true, title: "Remote Night" });
  for (const fullName of ["Ada Lovelace", "Ben Okafor"]) expect(await checkInAs(await createUser({ fullName }), event.code)).toBe("ok");
  await rpc("create_event_poll", { p_event_id: event.id, p_question: "Next game?", p_kind: "single", p_options: ["Doors", "Bedwars"], p_max_picks: null, p_correct: null });
  await rpc("ask_event_question", { p_event_id: event.id, p_text: "What should we play?" });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}`);
  await page.getByRole("link", { name: "Remote", exact: true }).click();
  await expect(page).toHaveURL(/\?tab=remote$/);
  const remote = page.getByTestId("remote");
  const show = remote.getByRole("group", { name: "Show on the projector" });

  // Nothing is open yet: it says so, never "On the projector".
  await expect(remote.getByText("Projector isn't open")).toBeVisible();
  await expect(remote.getByText("Will show when the projector opens.")).toBeVisible();
  await expect(remote.getByText("On the projector", { exact: true })).toHaveCount(0);
  await expect(show.getByRole("button", { name: "Check-in QR" })).toHaveAttribute("aria-pressed", "true");
  await expect(show.getByRole("button", { name: /^Teams/ })).toBeDisabled(); // none made
  await expectAccessible(page, "event remote");
  await expectLayoutOk(page, "event remote");
  await page.screenshot({ path: testInfo.outputPath("remote.png"), fullPage: true });

  const projector = await page.context().newPage();
  await projector.setViewportSize({ width: 1280, height: 720 });
  await projector.goto(`/officer/events/${event.id}/projector`);
  await expect(remote.getByText("On the projector", { exact: true })).toBeVisible({ timeout: 20_000 });

  // A draft poll: on screen first, opened from here, then closed.
  await show.getByRole("button", { name: /Next game\?/ }).click();
  await expect(view(projector)).toHaveAttribute("data-view", "poll");
  await expect(now(page)).toContainText("Next game?");
  await remote.getByRole("button", { name: "Open", exact: true }).click();
  await page.getByRole("dialog", { name: "Show results live?" }).getByRole("button", { name: "After voting" }).click();
  await expect(remote.getByRole("button", { name: "Close", exact: true })).toBeVisible();
  await expect(remote.getByRole("button", { name: "Show results", exact: true })).toBeDisabled();
  await expect(show.getByRole("button", { name: /Next game\?/ })).toContainText("Open");
  await remote.getByRole("button", { name: "Close", exact: true }).click();
  const results = remote.getByRole("button", { name: "Show results", exact: true });
  await results.click();
  await expect(results).toHaveAttribute("aria-pressed", "true");

  await show.getByRole("button", { name: /What should we play\?/ }).click();
  await expect(view(projector)).toHaveAttribute("data-view", "question");
  await expect(remote.getByRole("button", { name: /^Pick answers/ })).toBeVisible();
  await expect(now(page)).toBeInViewport(); // its controls, not where you tapped

  // The roll call asks first: it goes to everyone's phone.
  page.once("dialog", (d) => void d.dismiss());
  await show.getByRole("button", { name: /^Roll call/ }).click();
  await expect(view(projector)).toHaveAttribute("data-view", "question");
  page.once("dialog", (d) => void d.accept());
  await show.getByRole("button", { name: /^Roll call/ }).click();
  await expect(view(projector)).toHaveAttribute("data-view", "roll_call");
  await expect(remote.getByTestId("roll-call-count")).toContainText("2 to go");
  await remote.getByRole("button", { name: "End roll call" }).click();
  await expect(remote.getByTestId("roll-call-result")).toBeVisible();

  await show.getByRole("button", { name: "Check-in QR" }).click();
  await expect(view(projector)).toHaveAttribute("data-view", "idle");

  // The tabs lead away; the yellow button leads back.
  await page.getByRole("navigation", { name: "Event sections" }).getByRole("link", { name: /^Raffle/ }).click();
  await expect(remote).toHaveCount(0);
  await page.getByRole("link", { name: "Remote", exact: true }).click();
  await expect(remote).toBeVisible();
});

test("the winner's phone says You won! once the win stands, and only theirs", async ({ page, browser }, testInfo) => {
  const event = await createEvent({ open: true, title: "Prize Night" });
  const member = await createUser({ fullName: "Ada Lovelace" });
  expect(await checkInAs(member, event.code)).toBe("ok");
  await rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Robux gift card" });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=remote`);
  const projector = await page.context().newPage();
  await projector.setViewportSize({ width: 1280, height: 720 });
  await projector.goto(`/officer/events/${event.id}/projector`);
  const phone = await another(browser, page, member.uniqname, "/play");
  const remote = page.getByTestId("remote");
  await remote.getByRole("button", { name: /^Robux gift card/ }).click();
  await remote.getByRole("button", { name: "Spin", exact: true }).click();
  await expect(projector.getByTestId("projector-winner")).toBeVisible({ timeout: 15_000 });
  await expect(remote.getByText("Winner:")).toBeVisible({ timeout: 15_000 });

  // Still time for "Not here?": nothing on the phone, even after it asks again.
  await phone.reload();
  await expect(phone.getByTestId("my-presence")).toBeVisible();
  await expect(phone.getByText(/you won/i)).toHaveCount(0);

  // Someone who isn't the winner, checked in after the draw.
  const loser = await createUser({ fullName: "Ben Okafor" });
  expect(await checkInAs(loser, event.code)).toBe("ok");
  expect((await (await clientAs(loser)).rpc("my_raffle_wins")).data).toEqual([]);

  await remote.getByRole("button", { name: "Check-in QR" }).click();
  const card = phone.getByRole("dialog", { name: "You won!" });
  await expect(card).toBeVisible({ timeout: 10_000 });
  await expect(card).toContainText("Robux gift card");
  await expect(card).toContainText("Prize Night");
  await expectAccessible(phone, "you won");
  await phone.screenshot({ path: testInfo.outputPath("you-won.png") });
  expect((await (await clientAs(loser)).rpc("my_raffle_wins")).data).toEqual([]);

  // Closed once, it stays closed; Play keeps it to show an officer.
  await card.getByRole("button", { name: "Got it" }).click();
  const wins = phone.getByRole("list", { name: "Raffle wins" });
  await expect(wins).toContainText("You won Robux gift card!");
  await phone.reload();
  await expect(wins).toBeVisible();
  await expect(card).toHaveCount(0);
  await expectLayoutOk(phone, "Play with a win");
  await phone.context().close();
  expect((await admin.from("raffle_draws").select("notified_at, raffle_wheels!inner(event_id)").eq("raffle_wheels.event_id", event.id).single()).data!.notified_at).not.toBeNull();
});
