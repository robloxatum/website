// 21. Projector views fit one screen: the check-in Present page, the raffle
//     wheel (and its Epic mode), the live-question answers view (and its word
//     cloud), the poll results view and the live presenter, at phone sizes (390×844, 375×667) and on a laptop. No page
//     scrolling; Exit, the title, the wheel, Spin and the winner message are all
//     on screen at once. (Safe areas: env(safe-area-inset-*) is 0 here; the
//     padding uses max(…, env(…)), checked in the class list.)
import type { Locator, Page } from "@playwright/test";
import { admin, checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname } from "./support/db";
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

test("answers word cloud fits one screen, built only from answers an officer tapped Show", async ({ page }, testInfo) => {
  const event = await createEvent({ open: true, title: "Cloud Night" });
  const officerClient = await clientAs(await userByUniqname(SEEDED.officer));
  const { data: questionId } = await officerClient.rpc("ask_event_question", { p_event_id: event.id, p_text: "One word for this club?" });
  const texts = [
    "Obby", "obby builders", "Fun obby", "Creative", "creative people", "Friendly", "Lava", "Scripting", "Tycoons rule",
    "Racing", "Obby forever", "Supercalifragilisticexpialidocious", "Hidden secret", "Unreviewed thought",
  ];
  for (const [i, text] of texts.entries()) {
    const u = await createUser({ fullName: `Cloud Person${i}` });
    expect(await checkInAs(u, event.code)).toBe("ok");
    expect((await (await clientAs(u)).rpc("answer_event_question", { p_question_id: questionId, p_text: text })).error).toBeNull();
  }
  const { data: answers } = await officerClient.rpc("list_question_answers", { p_question_id: questionId });
  // Shown: all but two. One hidden, one nobody has looked at yet: neither may reach the cloud.
  for (const a of answers as { id: string; text: string }[]) {
    if (a.text === "Hidden secret") await officerClient.rpc("hide_question_answer", { p_answer_id: a.id });
    else if (a.text !== "Unreviewed thought") await officerClient.rpc("show_question_answer", { p_answer_id: a.id });
  }

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/answers`);
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "Word cloud" }).click();
  const cloud = main.getByRole("list", { name: "Word cloud" });
  // Bigger = more common; hidden and unreviewed answers are left out.
  await expect(cloud.getByRole("listitem").filter({ hasText: /^obby$/ })).toHaveAttribute("data-count", "4");
  await expect(cloud.getByRole("listitem").filter({ hasText: /^creative$/ })).toHaveAttribute("data-count", "2");
  await expect(cloud).not.toContainText("secret");
  await expect(cloud).not.toContainText("unreviewed");
  await expect(cloud).not.toContainText("thought");
  const size = (w: string) => cloud.getByRole("listitem").filter({ hasText: new RegExp(`^${w}$`) }).evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(await size("obby")).toBeGreaterThan(await size("lava"));

  for (const s of SIZES) {
    await resize(page, s);
    const label = `${s.width}×${s.height}`;
    await fitsOneScreen(page, `${label} word cloud`, {
      exit: main.getByRole("link", { name: "Exit" }),
      question: main.getByRole("heading", { level: 1 }),
      toggle: main.getByRole("button", { name: "Word cloud" }),
      "top word": cloud.getByRole("listitem").filter({ hasText: /^obby$/ }),
      "long word": cloud.getByRole("listitem").filter({ hasText: /^supercalifragilisticexpialidocious$/ }),
    });
    await page.screenshot({ path: testInfo.outputPath(`word-cloud-${label}.png`) });
  }
});

test("poll results view fits one screen: 8 options, hidden and shown, and a revealed quiz", async ({ page }, testInfo) => {
  const event = await createEvent({ open: true, title: "Poll Projector Night" });
  const officerClient = await clientAs(await userByUniqname(SEEDED.officer));
  const options = [
    "A really long option name that goes on for a while", "Tycoon", "Horror escape room", "Racing",
    "Tower defense", "Simulator", "Roleplay town with friends", "Something else entirely",
  ];
  const { data: pollId, error } = await officerClient.rpc("create_event_poll", {
    p_event_id: event.id,
    p_question: "Which kind of game should the club build together next semester? Pick the one you'd play most",
    p_kind: "quiz",
    p_options: options,
    p_correct: 7,
  });
  expect(error).toBeNull();
  expect((await officerClient.rpc("open_event_poll", { p_poll_id: pollId })).error).toBeNull();
  for (let i = 0; i < 6; i++) {
    const u = await createUser({ fullName: `Poll Person${i}` });
    expect(await checkInAs(u, event.code)).toBe("ok");
    const c = await clientAs(u);
    const mine = ((await c.rpc("my_open_polls")).data as { options: { id: string }[] }[])[0];
    expect((await c.rpc("vote_event_poll", { p_poll_id: pollId, p_option_ids: [mine.options[i % 3].id] })).error).toBeNull();
  }

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/polls/${pollId}`);
  const main = page.getByRole("main");
  const bar = () => ({
    exit: main.getByRole("link", { name: "Exit" }),
    question: main.getByRole("heading", { level: 1 }),
  });
  const opts = main.getByRole("list", { name: "Options" });
  await expect(opts.getByRole("listitem")).toHaveCount(8);
  for (const s of SIZES) {
    await resize(page, s);
    const label = `${s.width}×${s.height}`;
    await main.getByTestId("poll-body").evaluate((el) => el.scrollTo(0, 0));
    await fitsOneScreen(page, `${label} poll hidden`, {
      ...bar(),
      "show results": main.getByRole("button", { name: "Show results" }),
      "reveal answer": main.getByRole("button", { name: "Reveal answer" }),
      "first option": opts.getByRole("listitem").first(),
    });
    await opts.getByRole("listitem").last().scrollIntoViewIfNeeded();
    await fitsOneScreen(page, `${label} poll hidden scrolled`, { ...bar(), "last option": opts.getByRole("listitem").last() });
    await page.screenshot({ path: testInfo.outputPath(`poll-hidden-${label}.png`) });
  }

  await main.getByRole("button", { name: "Show results" }).click();
  await main.getByRole("button", { name: "Reveal answer" }).click();
  const results = main.getByRole("list", { name: "Results" });
  await expect(results.locator("[data-correct]")).toContainText("Roleplay town with friends");
  for (const s of SIZES) {
    await resize(page, s);
    const label = `${s.width}×${s.height}`;
    await main.getByTestId("poll-body").evaluate((el) => el.scrollTo(0, 0));
    await fitsOneScreen(page, `${label} poll results`, {
      ...bar(),
      "hide results": main.getByRole("button", { name: "Hide results" }),
      "first bar": results.getByRole("listitem").first(),
    });
    await main.getByTestId("voter-count").scrollIntoViewIfNeeded();
    await fitsOneScreen(page, `${label} poll results scrolled`, {
      ...bar(),
      "last bar": results.getByRole("listitem").last(),
      voters: main.getByTestId("voter-count"),
    });
    await page.screenshot({ path: testInfo.outputPath(`poll-results-${label}.png`) });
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

const PRESENTER_SIZES = [...SIZES, { width: 1920, height: 1080 }];

test("live presenter fits one screen: a quiz of 8 long options and a text question, results off and on, check-in open and closed, at 4 sizes", async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const event = await createEvent({ open: true, title: "Presenter Fit Night at the Michigan Union Ballroom" });
  const officerClient = await clientAs(await userByUniqname(SEEDED.officer));
  const options = [
    "A really long option name that goes on for a while", "Tycoon", "Horror escape room", "Racing",
    "Tower defense with a long name too", "Simulator", "Roleplay town with friends", "Something else entirely",
  ];
  const { data: pollId, error } = await officerClient.rpc("create_event_poll", {
    p_event_id: event.id,
    p_question: "Which kind of game should the club build together next semester? Pick the one you'd play the most, honestly",
    p_kind: "quiz",
    p_options: options,
    p_correct: 7,
  });
  expect(error).toBeNull();
  expect((await officerClient.rpc("set_poll_live_results", { p_poll_id: pollId, p_on: true })).error).toBeNull();
  expect((await officerClient.rpc("open_event_poll", { p_poll_id: pollId })).error).toBeNull();
  const { data: questionId } = await officerClient.rpc("ask_event_question", {
    p_event_id: event.id,
    p_text: "In one or two words, what should the club build next semester, and why would you play it every week?",
  });
  const words = ["Obby", "obby builders", "Fun obby", "Creative", "creative people", "Friendly", "Lava", "Scripting", "Tycoons rule", "Supercalifragilisticexpialidocious"];
  for (let i = 0; i < 10; i++) {
    const u = await createUser({ fullName: `Fit Person${i}` });
    expect(await checkInAs(u, event.code)).toBe("ok");
    const c = await clientAs(u);
    const mine = ((await c.rpc("my_open_polls")).data as { options: { id: string }[] }[])[0];
    expect((await c.rpc("vote_event_poll", { p_poll_id: pollId, p_option_ids: [mine.options[i % 8].id] })).error).toBeNull();
    expect((await c.rpc("answer_event_question", { p_question_id: questionId, p_text: words[i] })).error).toBeNull();
  }
  for (const a of (await officerClient.rpc("list_question_answers", { p_question_id: questionId })).data as { id: string }[]) {
    await officerClient.rpc("show_question_answer", { p_answer_id: a.id });
  }

  const main = page.getByRole("main");
  const results = main.getByRole("button", { name: "Show results" });
  const common = (s: { width: number }): Record<string, Locator> => ({
    exit: main.getByRole("link", { name: "Exit" }),
    ...(s.width >= 640 ? { fullscreen: main.getByRole("button", { name: "Fullscreen" }) } : {}),
    "show results": results,
    "hide count": main.getByRole("button", { name: /^(Hide|Show) count$/ }),
    title: main.getByRole("heading", { level: 1 }),
    directions: main.getByTestId("presenter-directions"),
  });

  for (const checkin of ["open", "closed"] as const) {
    if (checkin === "closed") await admin.from("events").update({ checkin_open: false }).eq("id", event.id);
    const side = (): Record<string, Locator> =>
      checkin === "open"
        ? { qr: main.getByRole("img", { name: /^QR code for / }), code: main.getByLabel(/^Code /), count: main.getByTestId("checkin-count") }
        : { closed: main.getByText("Check-in closed", { exact: true }) };

    for (const item of ["poll", "question"] as const) {
      await signIn(page, SEEDED.officer, `/officer/events/${event.id}/present/${item}/${item === "poll" ? pollId : questionId}`);
      await expect(main.getByRole("heading", { level: 1 })).toBeVisible();
      for (const shown of [false, true]) {
        if ((await results.getAttribute("aria-pressed")) !== String(shown)) await results.click();
        await expect(results).toHaveAttribute("aria-pressed", String(shown));
        const body: Record<string, Locator> =
          item === "poll"
            ? shown
              ? {
                  "first bar": main.getByRole("list", { name: "Results" }).getByRole("listitem").first(),
                  "last bar": main.getByRole("list", { name: "Results" }).getByRole("listitem").last(),
                  voters: main.getByTestId("voter-count"),
                  "reveal answer": main.getByRole("button", { name: "Reveal answer" }),
                }
              : {
                  "first option": main.getByRole("list", { name: "Options" }).getByRole("listitem").first(),
                  "last option": main.getByRole("list", { name: "Options" }).getByRole("listitem").last(),
                }
            : shown
              ? // The cloud box; its words are checked letter by letter below.
                { cloud: main.getByRole("list", { name: "Word cloud" }) }
              : { instructions: main.getByText("Type your answer on your phone (up to 50 characters)") };
        for (const s of PRESENTER_SIZES) {
          await resize(page, s);
          const label = `${s.width}×${s.height} ${item} results ${shown ? "on" : "off"}, check-in ${checkin}`;
          if (item === "question" && shown) {
            // A resize lays the cloud out again (with a fade): wait until it's laid out for this size.
            await expect
              .poll(
                () =>
                  main.getByTestId("presenter-body").evaluate((b) => {
                    const svgs = b.querySelectorAll("svg");
                    const w = svgs[0]?.getBoundingClientRect().width ?? 0;
                    return svgs.length === 1 && Math.abs(w - b.getBoundingClientRect().width) < 2;
                  }),
                { message: `${label}: cloud laid out` },
              )
              .toBe(true);
          }
          await fitsOneScreen(page, label, { ...common(s), ...side(), ...body });
          if (item === "question" && shown) {
            // The packed cloud: every word placed (none dropped or cut off), each inside the cloud.
            const cloud = main.getByRole("list", { name: "Word cloud" });
            await expect(cloud.getByRole("listitem"), `${label}: every word placed`).toHaveCount(11);
            // The letters themselves (ink, from canvas text metrics in the same font,
            // size, position and rotation), not the taller line box, stay inside the cloud.
            const outside = await cloud.evaluate((svg) => {
              const [vx, vy, vw, vh] = svg.getAttribute("viewBox")!.split(" ").map(Number);
              const ctx = document.createElement("canvas").getContext("2d")!;
              ctx.textAlign = "center";
              ctx.textBaseline = "alphabetic";
              return [...svg.querySelectorAll("text")]
                .filter((t) => {
                  const [, x, y, r] = t.getAttribute("transform")!.match(/translate\(([-\d.]+),([-\d.]+)\) rotate\((\d+)\)/)!.map(Number);
                  const cs = getComputedStyle(t);
                  ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
                  const m = ctx.measureText(t.textContent!);
                  // Ink box around the anchor, then turned (90°: (dx, dy) → (-dy, dx)).
                  const box = { l: -m.actualBoundingBoxLeft, r: m.actualBoundingBoxRight, t: -m.actualBoundingBoxAscent, b: m.actualBoundingBoxDescent };
                  const [l, rr, tt, bb] = r === 90 ? [x - box.b, x - box.t, y + box.l, y + box.r] : [x + box.l, x + box.r, y + box.t, y + box.b];
                  return l < vx - 0.5 || rr > vx + vw + 0.5 || tt < vy - 0.5 || bb > vy + vh + 0.5;
                })
                .map((t) => t.textContent);
            });
            expect(outside, `${label}: words cut off`).toEqual([]);
          }
          // Readable, not shrunk to nothing: the title is at least 12px on screen
          // (the worst case here, 8 long options with results on a 375×667 phone, is about 13px).
          const titleHeight = await main.getByRole("heading", { level: 1 }).evaluate((el) => {
            const zoom = Number(el.closest("[data-zoom]")?.getAttribute("data-zoom") ?? 1);
            return parseFloat(getComputedStyle(el).fontSize) * zoom;
          });
          expect(titleHeight, `${label}: title size`).toBeGreaterThanOrEqual(12);
          console.log(`${label}: title ${titleHeight.toFixed(1)}px`);
          await page.screenshot({ path: testInfo.outputPath(`presenter-${item}-results-${shown ? "on" : "off"}-checkin-${checkin}-${s.width}×${s.height}.png`) });
        }
      }
    }
  }
  const shell = await main.locator("> div").first().getAttribute("class");
  for (const side of ["top", "right", "bottom", "left"]) expect(shell).toContain(`env(safe-area-inset-${side})`);
});

const FIRST = ["Ava", "Ben", "Cam", "Dani", "Eli", "Fatima", "Gus", "Hana", "Isaac", "Jade", "Kofi", "Lena", "Mateo", "Nia", "Omar", "Priya", "Quinn", "Rosa", "Sam", "Tariq", "Uma", "Viktor"];
const LAST = ["Anderson", "Brooks", "Chen", "Diaz", "Evans", "Fischer", "Garcia", "Haddad", "Ito", "Johnson", "Kim", "Lopez", "Martinez", "Nguyen", "Okafor", "Patel", "Quinn", "Rossi", "Singh", "Thompson", "Ueda", "Vasquez"];

test("teams view fits one screen: 4 and 16 teams of ~20 players, every name whole, on phones and laptops", async ({ page }, testInfo) => {
  const event = await createEvent({ open: true, title: "Tournament Night at the Union" });
  for (let i = 0; i < 20; i++) {
    const u = await createUser({ fullName: `${FIRST[i]} ${LAST[i]}` });
    expect(await checkInAs(u, event.code)).toBe("ok");
  }
  const officerClient = await clientAs(await userByUniqname(SEEDED.officer));

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/teams`);
  const main = page.getByRole("main");
  for (const teams of [4, 16]) {
    // The draw before this one locked the teams.
    if (teams === 16) expect((await officerClient.rpc("update_event_team_settings", { p_event_id: event.id, p_locked: false })).error).toBeNull();
    expect((await officerClient.rpc("set_event_team_count", { p_event_id: event.id, p_count: teams })).error).toBeNull();
    // Every team has a limit, so each header shows "n/max" (200: the widest limit there is).
    const { data: ov } = await officerClient.rpc("event_teams_overview", { p_event_id: event.id });
    for (const t of (ov as { teams: { id: string }[] }).teams) {
      expect((await officerClient.rpc("set_event_team_max", { p_team_id: t.id, p_max: 200 })).error).toBeNull();
    }
    expect((await officerClient.rpc("shuffle_event_teams", { p_event_id: event.id })).error).toBeNull();
    const cards = page.getByTestId("team-card");
    await expect(cards).toHaveCount(teams);
    await expect(main.getByText(`20 players · ${teams} teams`)).toBeVisible();

    for (const size of SIZES) {
      await resize(page, size);
      const label = `${size.width}×${size.height} ${teams} teams`;
      const parts: Record<string, Locator> = {
        exit: main.getByRole("link", { name: "Exit" }),
        title: main.getByRole("heading", { level: 1, name: "Teams" }),
      };
      for (let i = 0; i < teams; i++) {
        parts[`card ${i + 1}`] = cards.nth(i);
        const names = cards.nth(i).getByRole("list").getByRole("listitem");
        if (await names.count()) parts[`card ${i + 1} last name`] = names.last();
      }
      await fitsOneScreen(page, label, parts);
      // Every name is whole: none wider than its column (each name is a span inside its li).
      const truncated = await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="team-card"] ul li')]
          .filter((li) => (li.firstElementChild?.getBoundingClientRect().width ?? 0) > li.clientWidth + 1)
          .map((li) => li.textContent),
      );
      expect(truncated, `${label}: names cut off`).toEqual([]);
      const headers = await page.evaluate(() =>
        [...document.querySelectorAll("[data-team-name]")]
          .filter((h) => h.getBoundingClientRect().width > h.parentElement!.clientWidth + 1)
          .map((h) => h.textContent),
      );
      expect(headers, `${label}: team names cut off`).toEqual([]);
      // The "n/200" badge is whole and inside its card.
      const badges = await page.evaluate(() =>
        [...document.querySelectorAll("[data-team-size]")]
          .filter((b) => {
            const r = b.getBoundingClientRect();
            const card = b.closest('[data-testid="team-card"]')!.getBoundingClientRect();
            return !/^\d+\/200$/.test(b.textContent ?? "") || r.right > card.right + 0.5 || r.left < card.left - 0.5 || b.scrollWidth > b.clientWidth + 1;
          })
          .map((b) => b.textContent),
      );
      expect(badges, `${label}: size badges cut off`).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`teams-${teams}-${size.width}×${size.height}.png`) });
    }
  }

  // Names as "First L." only; never a link.
  await expect(main.getByText("Ava A.", { exact: true })).toBeVisible();
  await expect(main.getByText("Ava Anderson")).toHaveCount(0);
  await expect(main.locator("a[href*='roblox.com']")).toHaveCount(0);
});
