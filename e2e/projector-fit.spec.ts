// 21. Projector views fit one screen: the raffle wheel and the live-question
//     answers view, at phone sizes (390×844, 375×667) and on a laptop. No page
//     scrolling; Exit, the title, the wheel, Spin and the winner message are all
//     on screen at once. (Safe areas: env(safe-area-inset-*) is 0 here; the
//     padding uses max(…, env(…)), checked in the class list.)
import type { Locator, Page } from "@playwright/test";
import { checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname } from "./support/db";
import { expect, signIn, test } from "./support/fixtures";

test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== "desktop", "sets its own screen sizes"));

const SIZES = [
  { width: 390, height: 844 },
  { width: 375, height: 667 },
  { width: 1280, height: 800 },
];

/** Resize and wait until the page is laid out at the new size (dvh and container units included). */
async function resize(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await page.waitForFunction(({ width, height }) => innerWidth === width && innerHeight === height, size);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

/** Nothing scrolls the page, and each locator is fully inside the screen. */
async function fitsOneScreen(page: Page, label: string, parts: Record<string, Locator>) {
  const { width, height } = page.viewportSize()!;
  // Polls: the first read can come before the new size is laid out.
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight), { message: `${label}: page height` }).toBeLessThanOrEqual(height);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth), { message: `${label}: page width` }).toBeLessThanOrEqual(width);
  for (const [name, part] of Object.entries(parts)) {
    const box = await part.boundingBox();
    expect(box, `${label}: ${name} is shown`).not.toBeNull();
    expect(box!.y, `${label}: ${name} top`).toBeGreaterThanOrEqual(0);
    expect(box!.x, `${label}: ${name} left`).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height, `${label}: ${name} bottom`).toBeLessThanOrEqual(height + 0.5);
    expect(box!.x + box!.width, `${label}: ${name} right`).toBeLessThanOrEqual(width + 0.5);
  }
}

test("raffle wheel and reel fit one screen on phones and laptops, idle and with a winner", async ({ page }, testInfo) => {
  const event = await createEvent({ open: true, title: "Raffle Night at the Union" });
  for (let i = 0; i < 8; i++) {
    const u = await createUser({ fullName: `Member Number${i}` });
    expect(await checkInAs(u, event.code)).toBe("ok");
  }
  const officerClient = await clientAs(await userByUniqname(SEEDED.officer));
  const { data: wheelId, error } = await officerClient.rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Robux gift card" });
  expect(error).toBeNull();

  await page.emulateMedia({ reducedMotion: "reduce" }); // the winner shows straight away
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/raffle/${wheelId}`);
  const main = page.getByRole("main");
  const parts = () => ({
    exit: main.getByRole("link", { name: "Exit" }),
    title: main.getByRole("heading", { level: 1, name: "Robux gift card" }),
    wheel: page.getByTestId("raffle-wheel"),
  });

  for (const size of SIZES) {
    await resize(page, size);
    const label = `${size.width}×${size.height}`;
    await expect(main.getByRole("button", { name: "Spin" })).toBeVisible();
    await fitsOneScreen(page, `${label} idle`, { ...parts(), spin: main.getByRole("button", { name: "Spin" }) });
    await page.screenshot({ path: testInfo.outputPath(`raffle-idle-${label}.png`) });
  }

  await main.getByRole("button", { name: "Spin" }).click();
  await expect(main.getByText("Winner")).toBeVisible();
  for (const size of SIZES) {
    await resize(page, size);
    const label = `${size.width}×${size.height}`;
    await fitsOneScreen(page, `${label} winner`, {
      ...parts(),
      winner: main.locator(`button[aria-describedby="reveal-hint"]`),
      "spin again": main.getByRole("button", { name: "Spin again" }),
      "draw again": main.getByRole("button", { name: "Not here? Draw again" }),
    });
    await page.screenshot({ path: testInfo.outputPath(`raffle-winner-${label}.png`) });
  }

  // Over 30 entrants: the name reel fits too.
  for (let i = 8; i < 32; i++) {
    const u = await createUser({ fullName: `Reel Person${i}` });
    expect(await checkInAs(u, event.code)).toBe("ok");
  }
  await page.reload();
  await expect(page.getByTestId("raffle-reel")).toBeVisible();
  for (const size of SIZES) {
    await resize(page, size);
    const label = `${size.width}×${size.height}`;
    await fitsOneScreen(page, `${label} reel`, {
      exit: main.getByRole("link", { name: "Exit" }),
      title: main.getByRole("heading", { level: 1, name: "Robux gift card" }),
      reel: page.getByTestId("raffle-reel"),
      spin: main.getByRole("button", { name: "Spin" }),
    });
    await page.screenshot({ path: testInfo.outputPath(`raffle-reel-${label}.png`) });
  }

  // Safe areas (notch, home bar), including the installed app.
  const shell = await main.locator("> div").first().getAttribute("class");
  for (const side of ["top", "right", "bottom", "left"]) expect(shell).toContain(`env(safe-area-inset-${side})`);
});

test("live-question answers view fits one screen; Exit stays on screen with many answers", async ({ page }, testInfo) => {
  const event = await createEvent({ open: true, title: "Question Night" });
  const officerClient = await clientAs(await userByUniqname(SEEDED.officer));
  const { data: questionId } = await officerClient.rpc("ask_event_question", {
    p_event_id: event.id,
    p_text: "What should we build next semester? Tell us the game you would want to make with the club this year",
  });
  for (let i = 0; i < 12; i++) {
    const u = await createUser({ fullName: `Answer Person${i}` });
    expect(await checkInAs(u, event.code)).toBe("ok");
    const c = await clientAs(u);
    expect((await c.rpc("answer_event_question", { p_question_id: questionId, p_text: `An obby with lava number ${i} and more` })).error).toBeNull();
  }
  const { data: answers } = await officerClient.rpc("list_question_answers", { p_question_id: questionId });
  for (const a of answers as { id: string }[]) await officerClient.rpc("show_question_answer", { p_answer_id: a.id });

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/answers`);
  const main = page.getByRole("main");
  const onScreen = main.getByRole("list", { name: "Answers on screen" });
  await expect(onScreen.getByRole("listitem")).toHaveCount(12);
  for (const size of SIZES) {
    await resize(page, size);
    const label = `${size.width}×${size.height}`;
    await onScreen.evaluate((el) => el.parentElement!.scrollTo(0, 0));
    await fitsOneScreen(page, `${label} answers`, {
      exit: main.getByRole("link", { name: "Exit" }),
      question: main.getByRole("heading", { level: 1 }),
      "first answer": onScreen.getByRole("listitem").first(),
    });
    // The answers scroll inside their own area; Exit stays put.
    await onScreen.getByRole("listitem").last().scrollIntoViewIfNeeded();
    await fitsOneScreen(page, `${label} answers scrolled`, {
      exit: main.getByRole("link", { name: "Exit" }),
      "last answer": onScreen.getByRole("listitem").last(),
    });
    await page.screenshot({ path: testInfo.outputPath(`answers-${label}.png`) });
  }
  const shell = await main.locator("> div").first().getAttribute("class");
  for (const side of ["top", "right", "bottom", "left"]) expect(shell).toContain(`env(safe-area-inset-${side})`);
});
