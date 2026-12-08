// 21. Projector views fit one screen: the check-in Present page, the raffle
//     wheel (and its Epic mode) and the live-question answers view, at phone sizes (390×844, 375×667) and on a laptop. No page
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
/** Over 30 names: one centered column: the name ticker above the wheel (not on it), the controls under it. */
async function bigWheelColumn(page: Page, label: string, under: Locator[]) {
  const box = async (l: Locator) => (await l.boundingBox())!;
  const center = page.viewportSize()!.width / 2;
  const ticker = await box(page.locator("[data-epic-ticker]"));
  const wheel = await box(page.getByTestId("raffle-wheel"));
  expect(Math.abs(wheel.x + wheel.width / 2 - center), `${label}: the wheel is centered`).toBeLessThan(2);
  expect(Math.abs(ticker.x + ticker.width / 2 - center), `${label}: the ticker is centered`).toBeLessThan(2);
  expect(ticker.y + ticker.height, `${label}: the ticker is above the wheel, not on it`).toBeLessThanOrEqual(wheel.y + 1);
  for (const l of under) expect((await box(l)).y, `${label}: the controls are under the wheel`).toBeGreaterThanOrEqual(wheel.y + wheel.height - 1);
  // The winner shows once (in the ticker): no separate winner card.
  await expect(page.getByRole("main").getByText("Winner", { exact: true })).toHaveCount(0);
}

async function fitsOneScreen(page: Page, label: string, parts: Record<string, Locator>) {
  const { width, height } = page.viewportSize()!;
  // One-off animations (the answers' pop overshoots to 104%) finish first:
  // this checks the layout, not a frame mid-animation. Endless ones are skipped.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => {})),
    ),
  );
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
    // ...and not cut off by a scrolling or clipping box it's inside.
    const clippedBy = await part.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const box = (b: DOMRect) => `${Math.round(b.left)},${Math.round(b.top)} → ${Math.round(b.right)},${Math.round(b.bottom)}`;
      for (let a = el.parentElement; a; a = a.parentElement) {
        if (getComputedStyle(a).overflowY === "visible" && getComputedStyle(a).overflowX === "visible") continue;
        const c = a.getBoundingClientRect();
        if (r.top < c.top - 0.5 || r.bottom > c.bottom + 0.5 || r.left < c.left - 0.5 || r.right > c.right + 0.5) {
          // Enough detail to see why from a CI log alone.
          return [
            `${a.tagName}.${String(a.className).slice(0, 60)}`,
            `part ${box(r)} in ${box(c)}`,
            `scroll ${a.scrollLeft},${a.scrollTop} of ${a.scrollWidth}×${a.scrollHeight} (client ${a.clientWidth}×${a.clientHeight})`,
            `transform ${getComputedStyle(el).transform}`,
            `animations ${document.getAnimations().length}`,
          ].join(" | ");
        }
      }
      return null;
    });
    expect(clippedBy, `${label}: ${name} is cut off`).toBeNull();
  }
}

test("raffle wheel fits one screen on phones and laptops, idle and with a winner, with up to 30 names and more", async ({ page }, testInfo) => {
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

  // Over 30 entrants: plain slices and the name box, idle and with a winner.
  for (let i = 8; i < 32; i++) {
    const u = await createUser({ fullName: `Christopher Number${i}` });
    expect(await checkInAs(u, event.code)).toBe("ok");
  }
  await page.reload();
  await expect(page.getByTestId("entrant-count")).toHaveText("31");
  await expect(page.getByTestId("wheel-name")).toBeVisible();
  const big = () => ({ ...parts(), "name box": page.getByTestId("wheel-name") });
  for (const size of SIZES) {
    await resize(page, size);
    const label = `${size.width}×${size.height}`;
    await fitsOneScreen(page, `${label} 31 names`, { ...big(), spin: main.getByRole("button", { name: "Spin" }) });
    await bigWheelColumn(page, `${label} 31 names`, [main.getByRole("button", { name: "Spin" })]);
    await page.screenshot({ path: testInfo.outputPath(`raffle-big-idle-${label}.png`) });
  }
  await main.getByRole("button", { name: "Spin" }).click();
  await expect(main.locator(`button[aria-describedby="reveal-hint"]`)).toBeVisible();
  for (const size of SIZES) {
    await resize(page, size);
    const label = `${size.width}×${size.height}`;
    await fitsOneScreen(page, `${label} 31 names winner`, {
      ...big(),
      winner: main.locator(`button[aria-describedby="reveal-hint"]`),
      "spin again": main.getByRole("button", { name: "Spin again" }),
      "draw again": main.getByRole("button", { name: "Not here? Draw again" }),
    });
    await bigWheelColumn(page, `${label} 31 names winner`, [
      main.locator("#reveal-hint"),
      main.getByRole("button", { name: "Spin again" }),
      main.getByRole("button", { name: "Not here? Draw again" }),
    ]);
    // The ticker shows the winner, in full ("Christopher N." isn't cut short).
    await expect(page.getByTestId("wheel-name")).toHaveText(await main.locator(`button[aria-describedby="reveal-hint"]`).innerText());
    expect(await page.getByTestId("wheel-name").evaluate((el) => el.scrollWidth <= el.clientWidth), `${label}: the name fits the ticker`).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`raffle-big-winner-${label}.png`) });
  }

  // Safe areas (notch, home bar), including the installed app.
  const shell = await main.locator("> div").first().getAttribute("class");
  for (const side of ["top", "right", "bottom", "left"]) expect(shell).toContain(`env(safe-area-inset-${side})`);
});

test("raffle Epic mode fits one screen: the switches, the reveal and the settled winner", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const event = await createEvent({ open: true, title: "Epic Raffle Night at the Union" });
  for (let i = 0; i < 8; i++) {
    const u = await createUser({ fullName: `Christopher Number${i}` });
    expect(await checkInAs(u, event.code)).toBe("ok");
  }
  const officerClient = await clientAs(await userByUniqname(SEEDED.officer));
  const { data: wheelId, error } = await officerClient.rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Robux gift card" });
  expect(error).toBeNull();

  // Reduced motion: the calm Epic show (the same layout, quicker to check).
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/raffle/${wheelId}`);
  const main = page.getByRole("main");
  await main.getByRole("switch", { name: "Epic" }).click();
  const bar = () => ({
    exit: main.getByRole("link", { name: "Exit" }),
    epic: main.getByRole("switch", { name: "Epic" }),
    sound: main.getByRole("button", { name: "Sound" }),
  });
  const parts = () => ({
    ...bar(),
    title: main.getByRole("heading", { level: 1, name: "Robux gift card" }),
    wheel: page.getByTestId("raffle-wheel"),
  });

  for (const size of SIZES) {
    await resize(page, size);
    const label = `${size.width}×${size.height}`;
    await fitsOneScreen(page, `${label} epic idle`, { ...parts(), spin: main.getByRole("button", { name: "Spin" }) });
    await page.screenshot({ path: testInfo.outputPath(`raffle-epic-idle-${label}.png`) });
  }

  // One draw per size: the reveal (the name huge in the middle), then the
  // settled winner card with every button on screen.
  const show = page.getByTestId("epic-show");
  for (const [i, size] of SIZES.entries()) {
    await resize(page, size);
    const label = `${size.width}×${size.height}`;
    await main.getByRole("button", { name: i === 0 ? "Spin" : "Spin again", exact: true }).click();
    await expect(show).toHaveAttribute("data-step", "reveal", { timeout: 10_000 });
    await fitsOneScreen(page, `${label} epic reveal`, { ...bar(), "winner banner": page.getByTestId("epic-winner") });
    await page.screenshot({ path: testInfo.outputPath(`raffle-epic-reveal-${label}.png`) });
    await expect(show).toHaveAttribute("data-step", "settled", { timeout: 10_000 });
    await fitsOneScreen(page, `${label} epic winner`, {
      ...parts(),
      winner: main.locator(`button[aria-describedby="reveal-hint"]`),
      "spin again": main.getByRole("button", { name: "Spin again" }),
      "draw again": main.getByRole("button", { name: "Not here? Draw again" }),
    });
    await page.screenshot({ path: testInfo.outputPath(`raffle-epic-winner-${label}.png`) });
  }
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

test("check-in Present page fits one screen: QR, code, count and the check-in button, open, closed and with the count hidden", async ({ page }, testInfo) => {
  const event = await createEvent({ open: true, title: "Game Night at the Union" });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/present`);
  const main = page.getByRole("main");
  const parts = () => ({
    exit: main.getByRole("link", { name: "Exit" }),
    title: main.getByRole("heading", { level: 1, name: "Game Night at the Union" }),
    qr: main.getByRole("img", { name: /^QR code for / }),
    "scan, or go to": main.getByText("Scan, or go to"),
    code: main.getByLabel(/^Code /),
    "on your laptop": main.getByText(/^On your laptop:/),
  });
  const count = main.getByText("checked in", { exact: true });
  await expect(main.getByRole("img", { name: /^QR code for / })).toBeVisible();

  for (const state of ["open", "closed"] as const) {
    const toggle = main.getByRole("button", { name: state === "open" ? "Close check-in" : "Open check-in" });
    await expect(toggle).toBeVisible();
    for (const size of SIZES) {
      await resize(page, size);
      const label = `${size.width}×${size.height} ${state}`;
      await fitsOneScreen(page, label, { ...parts(), count, toggle, "hide count": main.getByRole("button", { name: "Hide count" }) });
      await page.screenshot({ path: testInfo.outputPath(`present-${state}-${size.width}×${size.height}.png`) });
    }
    if (state === "open") await toggle.click();
  }
  await expect(main.getByText("Check-in closed", { exact: true })).toBeVisible();

  // Count hidden: gone from the page, and the column re-centers with no gap.
  await main.getByRole("button", { name: "Hide count" }).click();
  await expect(count).toHaveCount(0);
  const column = main.getByLabel(/^Code /).locator("..");
  for (const size of SIZES) {
    await resize(page, size);
    const label = `${size.width}×${size.height} count hidden`;
    await fitsOneScreen(page, label, {
      ...parts(),
      toggle: main.getByRole("button", { name: "Open check-in" }),
      "show count": main.getByRole("button", { name: "Show count" }),
    });
    if (size.width >= 1024) {
      // Beside the QR (lg+): the column sits in the middle of its row.
      const [col, row] = await Promise.all([column.boundingBox(), column.locator("..").boundingBox()]);
      expect(Math.abs(col!.y + col!.height / 2 - (row!.y + row!.height / 2)), `${label}: column centered`).toBeLessThanOrEqual(2);
    }
    await page.screenshot({ path: testInfo.outputPath(`present-count-hidden-${size.width}×${size.height}.png`) });
  }

  const shell = await main.locator("> div").first().getAttribute("class");
  for (const side of ["top", "right", "bottom", "left"]) expect(shell).toContain(`env(safe-area-inset-${side})`);
});
