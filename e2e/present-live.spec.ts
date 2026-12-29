// 24. Live presenter: from the officer event page, Present on a live question
//     or a poll opens one full-screen view: the check-in QR and code (or
//     "Check-in closed") with how to answer, beside the question or poll.
//     Results stay hidden until Show results (button or R; ignored while
//     typing; off again after a reload), then show exactly as officers see
//     them, live: the word cloud of Shown answers, bars, stars and average, a
//     quiz's bars and Reveal answer. Closed or deleted while on screen, it says
//     so. Officers only. The answers projector's word cloud uses only Shown
//     answers too, and turns off when the projected question changes.
import type { Page } from "@playwright/test";
import { admin, checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname, type TestUser } from "./support/db";
import { answers, expect, expectAccessible, signIn, test } from "./support/fixtures";

async function officer() {
  return clientAs(await userByUniqname(SEEDED.officer));
}

async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await (await officer()).rpc(fn, args);
  expect(error, fn).toBeNull();
  return data;
}

async function members(code: string, n: number, name: string) {
  const out: TestUser[] = [];
  for (let i = 0; i < n; i++) {
    const u = await createUser({ fullName: `${name} Person${i}` });
    expect(await checkInAs(u, code)).toBe("ok");
    out.push(u);
  }
  return out;
}

async function answer(u: TestUser, questionId: string, text: string) {
  expect((await (await clientAs(u)).rpc("answer_event_question", { p_question_id: questionId, p_text: text })).error).toBeNull();
}

/** Votes for the options at these 0-based positions (in option order). */
async function vote(u: TestUser, pollId: string, picks: number[]) {
  const c = await clientAs(u);
  const poll = ((await c.rpc("my_open_polls")).data as { poll_id: string; options: { id: string }[] }[]).find((p) => p.poll_id === pollId)!;
  expect((await c.rpc("vote_event_poll", { p_poll_id: pollId, p_option_ids: picks.map((i) => poll.options[i].id) })).error).toBeNull();
}

async function answerIds(questionId: string) {
  return new Map(((await rpc("list_question_answers", { p_question_id: questionId })) as { id: string; text: string }[]).map((a) => [a.text, a.id]));
}

const resultsToggle = (page: Page) => page.getByRole("button", { name: "Show results" });

/** The check-in side: QR, code and directions while check-in is open. */
async function expectCheckinSide(page: Page, code: string) {
  await expect(page.getByRole("img", { name: /^QR code for .*\/checkin\?code=/ })).toBeVisible();
  await expect(page.getByLabel(`Code ${code.split("").join(" ")}`)).toBeVisible();
  await expect(page.getByTestId("presenter-directions")).toHaveText(
    /^Answer on your phone: open .+\/checkin\. Already checked in\? It pops up automatically\.$/,
  );
}

/** Types R in a text box (added for the test): the shortcut must ignore it. */
async function typeRInABox(page: Page) {
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.setAttribute("aria-label", "Scratch box");
    document.body.append(input);
  });
  await page.getByLabel("Scratch box").focus();
  await page.keyboard.press("r");
  await page.getByLabel("Scratch box").evaluate((el) => el.remove());
}

test("text question: Present → question and how to answer; R shows the word cloud of Shown answers, live; closed and removed", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "officer tools: desktop (phones are covered by projector-fit)");
  const event = await createEvent({ open: true, title: "Presenter Question Night" });
  const people = await members(event.code, 4, "Cloudy");
  const questionId = (await rpc("ask_event_question", { p_event_id: event.id, p_text: "One word for this club?" })) as string;
  await answer(people[0], questionId, "Obby fun");
  await answer(people[1], questionId, "Obby rules");
  await answer(people[2], questionId, "Lava");
  await answer(people[3], questionId, "Secret word");
  const ids = await answerIds(questionId);
  await rpc("show_question_answer", { p_answer_id: ids.get("Obby fun") });
  await rpc("show_question_answer", { p_answer_id: ids.get("Obby rules") });
  await rpc("hide_question_answer", { p_answer_id: ids.get("Secret word") });
  // "Lava" is left as is: not shown, not hidden.

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=questions`);
  await page.getByRole("region", { name: "Live questions" }).getByRole("link", { name: /^Open on this device/ }).click();
  await expect(page).toHaveURL(new RegExp(`/officer/events/${event.id}/present/question/${questionId}$`));
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 1, name: "One word for this club?" })).toBeVisible();
  await expect(main.getByText("Type your answer on your phone (up to 50 characters)")).toBeVisible();
  await expectCheckinSide(page, event.code);
  await expect(main.getByText("Open", { exact: true })).toBeVisible();
  // Results hidden by default: no cloud, nothing read.
  await expect(resultsToggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(main.getByRole("list", { name: "Word cloud" })).toHaveCount(0);
  await expectAccessible(page, "presenter: question");

  // R: the word cloud, from Shown answers only.
  await page.keyboard.press("r");
  await expect(resultsToggle(page)).toHaveAttribute("aria-pressed", "true");
  const cloud = main.getByRole("list", { name: "Word cloud" });
  await expect(cloud.getByRole("listitem").filter({ hasText: /^obby$/ })).toHaveAttribute("data-count", "2");
  await expect(main.getByText("Type your answer on your phone (up to 50 characters)")).toHaveCount(0);
  await expect(main.getByRole("heading", { level: 1, name: "One word for this club?" })).toBeVisible();
  await expect(cloud).not.toContainText("lava");
  await expect(cloud).not.toContainText("secret");

  // Live: an officer shows "Lava"; it joins the cloud without a reload.
  await rpc("show_question_answer", { p_answer_id: ids.get("Lava") });
  await expect(cloud.getByRole("listitem").filter({ hasText: /^lava$/ })).toBeVisible();

  // R is ignored while typing; R again (or the button) hides the results.
  await typeRInABox(page);
  await expect(resultsToggle(page)).toHaveAttribute("aria-pressed", "true");
  await resultsToggle(page).click();
  await expect(resultsToggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(cloud).toHaveCount(0);
  await expect(main.getByText("Type your answer on your phone (up to 50 characters)")).toBeVisible();

  // The packed cloud: SVG text, sizes by count, only 0° or 90°, all inside the cloud.
  await page.keyboard.press("r");
  await expect(cloud).toBeVisible();
  await expect(cloud.getByRole("listitem")).toHaveCount(4); // obby, fun, rules, lava: every word placed
  const layoutOf = () =>
    cloud.getByRole("listitem").evaluateAll((els) =>
      els.map((e) => `${e.textContent}@${e.getAttribute("transform")}:${(e as SVGTextElement).style.fontSize}`).sort(),
    );
  const before = await layoutOf();
  for (const t of before) expect(t).toMatch(/rotate\((0|90)\)/);
  const obbySize = await cloud.getByRole("listitem").filter({ hasText: /^obby$/ }).evaluate((e) => parseFloat((e as SVGTextElement).style.fontSize));
  const lavaSize = await cloud.getByRole("listitem").filter({ hasText: /^lava$/ }).evaluate((e) => parseFloat((e as SVGTextElement).style.fontSize));
  expect(obbySize).toBeGreaterThan(lavaSize);

  // Off by default after a reload, even if it was on; and the same answers lay out the same way (seeded by the question).
  await page.reload();
  await expect(resultsToggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(main.getByRole("list", { name: "Word cloud" })).toHaveCount(0);
  await answers(resultsToggle(page));
  await page.keyboard.press("r");
  await expect(cloud.getByRole("listitem")).toHaveCount(4);
  expect(await layoutOf()).toEqual(before);
  await page.keyboard.press("r");

  // Closed while on screen: it says so (and can still show its cloud).
  await rpc("close_event_question", { p_question_id: questionId });
  await expect(main.getByText("Closed", { exact: true })).toBeVisible();
  await page.keyboard.press("r");
  await expect(cloud.getByRole("listitem").filter({ hasText: /^obby$/ })).toBeVisible();

  // Deleted while on screen: it says so; nothing breaks, nothing left to show.
  await rpc("delete_event_question", { p_question_id: questionId });
  await expect(main.getByRole("heading", { level: 1, name: "This question was removed" })).toBeVisible();
  await expect(cloud).toHaveCount(0);
  await expect(resultsToggle(page)).toBeDisabled();
  await expect(page.getByRole("img", { name: /^QR code for / })).toBeVisible();
});

test("single-choice poll: options; Show results → bars with count and %, live; R; off after reload; closed and removed", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "officer tools: desktop (phones are covered by projector-fit)");
  const event = await createEvent({ open: true, title: "Presenter Poll Night" });
  const people = await members(event.code, 6, "Voter");
  const pollId = (await rpc("create_event_poll", {
    p_event_id: event.id,
    p_question: "Best game night snack?",
    p_kind: "single",
    p_options: ["Pizza", "Chips", "Fruit"],
  })) as string;
  await rpc("set_poll_live_results", { p_poll_id: pollId, p_on: true });
  await rpc("open_event_poll", { p_poll_id: pollId });
  for (const [i, pick] of [0, 0, 0, 1, 1].entries()) await vote(people[i], pollId, [pick]);

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=polls`);
  await page.getByRole("article", { name: "Best game night snack?" }).getByRole("link", { name: /^Open on this device/ }).click();
  await expect(page).toHaveURL(new RegExp(`/officer/events/${event.id}/present/poll/${pollId}$`));
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 1, name: "Best game night snack?" })).toBeVisible();
  await expectCheckinSide(page, event.code);
  const options = main.getByRole("list", { name: "Options" });
  await expect(options.getByRole("listitem")).toHaveText(["Pizza", "Chips", "Fruit"]);
  // Hidden by default: no counts anywhere on screen.
  await expect(resultsToggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(main.getByRole("list", { name: "Results" })).toHaveCount(0);
  await expect(main).not.toContainText(/\d+\s*%/);
  await expectAccessible(page, "presenter: poll");

  await resultsToggle(page).click();
  const results = main.getByRole("list", { name: "Results" });
  await expect(results.getByRole("listitem")).toHaveCount(3);
  await expect(results.getByRole("listitem").nth(0)).toContainText("3 · 60%");
  await expect(results.getByRole("listitem").nth(1)).toContainText("2 · 40%");
  await expect(main.getByTestId("voter-count")).toHaveText("5 voters");
  await expect(options).toHaveCount(0);
  await expectAccessible(page, "presenter: poll results");

  // Live: a new vote moves the bars without a reload.
  await vote(people[5], pollId, [2]);
  await expect(main.getByTestId("voter-count")).toHaveText("6 voters");
  await expect(results.getByRole("listitem").nth(0)).toContainText("3 · 50%");
  await expect(results.getByRole("listitem").nth(2)).toContainText("1 · 17%");

  // R toggles; ignored while typing.
  await page.keyboard.press("r");
  await expect(results).toHaveCount(0);
  await typeRInABox(page);
  await expect(results).toHaveCount(0);
  await page.keyboard.press("r");
  await expect(results).toBeVisible();

  // Off by default after a reload.
  await page.reload();
  await expect(resultsToggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(main.getByRole("list", { name: "Results" })).toHaveCount(0);
  await expect(options.getByRole("listitem")).toHaveCount(3);

  // Closed, then deleted, while on screen.
  await rpc("close_event_poll", { p_poll_id: pollId });
  await expect(main.getByText("Closed", { exact: true })).toBeVisible();
  await expect(main.getByText("Answer on your phone:")).toHaveCount(0); // nothing left to answer
  await rpc("delete_event_poll", { p_poll_id: pollId });
  await expect(main.getByRole("heading", { level: 1, name: "This poll was removed" })).toBeVisible();
  await expect(resultsToggle(page)).toBeDisabled();
  await page.keyboard.press("r");
  await expect(resultsToggle(page)).toHaveAttribute("aria-pressed", "false");
});

test("rating poll: 1 to 5 stars; Show results → stars and the average, live", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "officer tools: desktop (phones are covered by projector-fit)");
  const event = await createEvent({ open: true, title: "Presenter Rating Night" });
  const people = await members(event.code, 6, "Rater");
  const pollId = (await rpc("create_event_poll", { p_event_id: event.id, p_question: "How was tonight?", p_kind: "rating", p_options: null })) as string;
  await rpc("set_poll_live_results", { p_poll_id: pollId, p_on: true });
  await rpc("open_event_poll", { p_poll_id: pollId });
  for (const [i, pick] of [4, 3, 3, 3, 3].entries()) await vote(people[i], pollId, [pick]);

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/present/poll/${pollId}`);
  const main = page.getByRole("main");
  const options = main.getByRole("list", { name: "Options" });
  for (const n of [1, 2, 3, 4, 5]) await expect(options.getByRole("img", { name: `${n} ${n === 1 ? "star" : "stars"}`, exact: true })).toBeVisible();
  await expect(main.getByTestId("rating-average")).toHaveCount(0);

  await resultsToggle(page).click();
  await expect(main.getByTestId("rating-average")).toHaveText("4.2 average");
  const results = main.getByRole("list", { name: "Results" });
  await expect(results.getByRole("listitem").nth(3)).toContainText("4 · 80%");
  await expect(results.getByRole("listitem").nth(4)).toContainText("1 · 20%");
  await vote(people[5], pollId, [0]);
  await expect(main.getByTestId("rating-average")).toHaveText("3.7 average");
  await expect(main.getByTestId("voter-count")).toHaveText("6 voters");
});

test("quiz: options never mark the answer; Show results → bars, Reveal answer turns the right one green", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "officer tools: desktop (phones are covered by projector-fit)");
  const event = await createEvent({ open: true, title: "Presenter Quiz Night" });
  const people = await members(event.code, 5, "Quizzer");
  const pollId = (await rpc("create_event_poll", {
    p_event_id: event.id,
    p_question: "What year did Roblox launch?",
    p_kind: "quiz",
    p_options: ["2004", "2006", "2010"],
    p_correct: 2,
  })) as string;
  await rpc("open_event_poll", { p_poll_id: pollId });
  for (const [i, pick] of [1, 1, 1, 0, 0].entries()) await vote(people[i], pollId, [pick]);

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=polls`);
  await page.getByRole("article", { name: "What year did Roblox launch?" }).getByRole("link", { name: /^Open on this device/ }).click();
  const main = page.getByRole("main");
  const options = main.getByRole("list", { name: "Options" });
  await expect(options.getByRole("listitem")).toHaveText(["2004", "2006", "2010"]);
  await expect(main.locator("[data-correct]")).toHaveCount(0);
  await expect(main).not.toContainText("Correct");

  await page.keyboard.press("r");
  const results = main.getByRole("list", { name: "Results" });
  // Not live: how many voted, no counts, until voting is over.
  await expect(main.getByTestId("voter-count")).toHaveText("5 voters");
  await expect(main.getByText("Results show when voting closes.")).toBeVisible();
  await expect(results).toHaveCount(0);
  await expect(main).not.toContainText(/\d+\s*%/);
  // Not revealed yet: no green bar, no "Correct".
  await expect(main.locator("[data-correct]")).toHaveCount(0);
  await expect(main).not.toContainText("Correct");
  await main.getByRole("button", { name: "Reveal answer" }).click();
  await expect(results.getByRole("listitem").nth(1)).toContainText("3 · 60%");
  await expect(results.locator("[data-correct]")).toContainText("2006");
  await expect(results.locator("[data-correct]")).toContainText("Correct");
  await expect(main.getByRole("button", { name: "Reveal answer" })).toHaveCount(0);

  // Results off again: the options still don't mark it, even revealed.
  await page.keyboard.press("r");
  await expect(options.getByRole("listitem")).toHaveCount(3);
  await expect(main.locator("[data-correct]")).toHaveCount(0);
  await expect(main).not.toContainText("Correct");
});

test("presenter pages are for officers only: a member gets Officers only, never the question, poll or results", async ({ page }) => {
  const event = await createEvent({ open: true, title: "Presenter Privacy Night" });
  const [member] = await members(event.code, 1, "Nosy");
  const questionId = (await rpc("ask_event_question", { p_event_id: event.id, p_text: "Private question text?" })) as string;
  const pollId = (await rpc("create_event_poll", { p_event_id: event.id, p_question: "Private poll text?", p_kind: "single", p_options: ["Yes", "No"] })) as string;
  await signIn(page, member, `/officer/events/${event.id}/present/question/${questionId}`);
  await expect(page.getByRole("heading", { name: "Officers only" })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Private question text?");
  await page.goto(`/officer/events/${event.id}/present/poll/${pollId}`);
  await expect(page.getByRole("heading", { name: "Officers only" })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Private poll text?");
  await expect(page.getByRole("img", { name: /^QR code for / })).toHaveCount(0);
});

test("answers projector: the word cloud uses only Shown answers, and turns off when the projected question changes", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "officer tools: desktop");
  const event = await createEvent({ open: true, title: "Cloud Reset Night" });
  const people = await members(event.code, 3, "Answerer");
  const first = (await rpc("ask_event_question", { p_event_id: event.id, p_text: "Favorite genre?" })) as string;
  await answer(people[0], first, "Tycoon");
  await answer(people[1], first, "Horror");
  await answer(people[2], first, "Racing");
  const ids = await answerIds(first);
  await rpc("show_question_answer", { p_answer_id: ids.get("Tycoon") });
  await rpc("hide_question_answer", { p_answer_id: ids.get("Racing") });

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/answers`);
  const main = page.getByRole("main");
  const toggle = main.getByRole("button", { name: "Word cloud" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  const cloud = main.getByRole("list", { name: "Word cloud" });
  await expect(cloud.getByRole("listitem")).toHaveText(["tycoon"]);
  // Shown later: it joins, live.
  await rpc("show_question_answer", { p_answer_id: ids.get("Horror") });
  await expect(cloud.getByRole("listitem")).toHaveCount(2);
  await expect(cloud).not.toContainText("racing");

  // A new question goes up: the cloud turns off (it was for the old one).
  await rpc("close_event_question", { p_question_id: first });
  await rpc("ask_event_question", { p_event_id: event.id, p_text: "Favorite map?" });
  await expect(main.getByRole("heading", { level: 1, name: "Favorite map?" })).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(cloud).toHaveCount(0);
});

test("check-in closed: the presenter shows Check-in closed instead of the QR and code, and keeps the directions", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "officer tools: desktop");
  const event = await createEvent({ open: true, title: "Presenter Closed Night" });
  const questionId = (await rpc("ask_event_question", { p_event_id: event.id, p_text: "Still here?" })) as string;
  await admin.from("events").update({ checkin_open: false }).eq("id", event.id);
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/present/question/${questionId}`);
  const main = page.getByRole("main");
  await expect(main.getByText("Check-in closed", { exact: true })).toBeVisible();
  await expect(main.getByRole("img", { name: /^QR code for / })).toHaveCount(0);
  await expect(main.getByLabel(/^Code /)).toHaveCount(0);
  await expect(main.getByTestId("presenter-directions")).toContainText("Already checked in? It pops up automatically.");
});
