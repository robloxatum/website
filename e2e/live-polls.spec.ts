// 22. Live polls: an officer creates Single and Multiple choice polls (drafts),
//     opens them; a checked-in member gets the popup right away and votes once;
//     the officer sees how many voted, and the results once voting closes (or
//     live, if turned on first: voters are told), from 5 voters; the member
//     never sees results or counts. Rating and quiz polls; the projector keeps
//     results hidden until Show results; Reveal answer turns the right option
//     green and tells voters "Correct!" or "Not quite".
import type { Locator, Page } from "@playwright/test";
import { checkInAs, clientAs, createEvent, createUser, SEEDED, updateEvent, type TestUser } from "./support/db";
import { expect, signIn, test } from "./support/fixtures";

async function createPoll(
  officer: Page,
  poll: { question: string; kind: "Single choice" | "Multiple choice" | "Rating" | "Quiz"; options?: string[]; maxPicks?: string; correct?: number },
) {
  const form = officer.getByRole("form", { name: "Create poll" });
  const fold = officer.getByRole("button", { name: "New poll" }); // folded once there are polls
  if ((await fold.getAttribute("aria-expanded")) === "false") await fold.click();
  await form.getByLabel("Poll question").fill(poll.question);
  await form.getByRole("radio", { name: new RegExp(`^${poll.kind}`) }).check();
  const options = poll.options ?? [];
  for (const [i, text] of options.entries()) {
    if (i >= 2) await form.getByRole("button", { name: "Add option" }).click();
    await form.getByLabel(`Option ${i + 1}`, { exact: true }).fill(text);
  }
  if (poll.maxPicks) await form.getByLabel("Max picks").selectOption({ label: poll.maxPicks });
  if (poll.correct !== undefined) await form.getByRole("radio", { name: `Option ${poll.correct + 1} is correct` }).check();
  await form.getByRole("button", { name: "Create poll" }).click();
  const card = officer.getByRole("article", { name: poll.question });
  await expect(card).toBeVisible();
  await expect(card.getByText("Draft", { exact: true })).toBeVisible();
  return card;
}

const pollIdOf = (href: string | null) => href!.split("/").at(-1)!;

/** Open asks whether results show live. */
async function openPoll(card: Locator, results: "After voting" | "Show live" = "After voting") {
  await card.getByRole("button", { name: "Open", exact: true }).click();
  await card.getByRole("dialog", { name: "Show results live?" }).getByRole("button", { name: results }).click();
  await expect(card.getByRole("dialog")).toHaveCount(0);
}

/** Close a poll that has votes: it asks first. */
async function closePoll(card: Locator) {
  await expect(card.getByTestId("voter-count")).toHaveText(/^[1-9]/);
  await card.getByRole("button", { name: "Close", exact: true }).click();
  await card.getByRole("dialog", { name: /^Close this poll with \d+ votes?\?$/ }).getByRole("button", { name: "Close poll" }).click();
}

/** Votes in the event's open poll, for the options with these texts (rating: "4 stars"). */
async function vote(user: TestUser, ...texts: string[]) {
  const c = await clientAs(user);
  const poll = ((await c.rpc("my_open_polls")).data as { poll_id: string; options: { id: string; text: string }[] }[])[0];
  const picks = texts.map((t) => poll.options.find((o) => o.text === t)!.id);
  expect((await c.rpc("vote_event_poll", { p_poll_id: poll.poll_id, p_option_ids: picks })).error).toBeNull();
}

async function threeMore(code: string) {
  const out: TestUser[] = [];
  for (let i = 0; i < 3; i++) {
    const u = await createUser({ fullName: `Extra Voter${i}` });
    expect(await checkInAs(u, code)).toBe("ok");
    out.push(u);
  }
  return out;
}

/** Nothing on the member's screen that looks like a result. */
async function expectNoResults(page: Page) {
  const body = page.locator("body");
  await expect(body).not.toContainText(/\d+\s*%/);
  await expect(body).not.toContainText(/\bvoters?\b/i);
  await expect(page.getByRole("list", { name: "Results" })).toHaveCount(0);
}

test("officer creates Single and Multiple choice polls → member votes in the popup → results only after voting, or live if turned on, from 5 voters; members never see results", async ({ page, browser }) => {
  const event = await createEvent({ open: true, title: "Poll Night" });
  const ada = await createUser({ fullName: "Ada Voter", nickname: "Ada" });
  const ben = await createUser({ fullName: "Ben Voter" });
  const elsewhere = await createUser({ fullName: "Cal Elsewhere" });
  const other = await createEvent({ open: true, title: "Other Night" });
  for (const u of [ada, ben]) expect(await checkInAs(u, event.code)).toBe("ok");
  expect(await checkInAs(elsewhere, other.code)).toBe("ok");
  const extras = await threeMore(event.code);

  await signIn(page, ada, "/checkin");
  await expect(page.getByRole("heading", { name: /Event Check-In/ })).toBeVisible();

  const officer = await browser.newPage();
  await signIn(officer, SEEDED.officer, `/officer/events/${event.id}?tab=polls`);
  const panel = officer.getByRole("region", { name: "Live polls" });

  // Single choice: a draft until it's opened (no popup yet).
  const single = await createPoll(officer, { question: "  Best   map tonight? ", kind: "Single choice", options: ["Obby", "Tycoon", "Horror"] });
  await expect(single.getByRole("heading", { name: "Best map tonight?" })).toBeVisible();
  const popup = page.getByRole("dialog", { name: "Best map tonight?" });
  await page.waitForTimeout(1000);
  await expect(popup).toHaveCount(0);

  await openPoll(single);
  await expect(single.getByText("Open", { exact: true })).toBeVisible();

  // The popup appears right away: radio buttons, Vote once one is picked.
  await expect(popup).toBeVisible();
  await expect(popup).toContainText("Live poll · Poll Night");
  await expect(popup.getByRole("radio")).toHaveCount(3);
  await expect(popup.getByRole("radio", { name: "Obby" })).toBeFocused();
  await expect(popup.getByRole("button", { name: "Vote" })).toBeDisabled();
  await popup.getByRole("radio", { name: "Tycoon" }).check();
  await popup.getByRole("radio", { name: "Obby" }).check(); // changing your mind before voting is fine
  await expect(popup.getByRole("radio", { name: "Tycoon" })).not.toBeChecked();
  await popup.getByRole("button", { name: "Vote" }).click();
  await expect(popup.getByText("Vote received")).toBeVisible();
  await expectNoResults(page);

  await expect(popup).not.toContainText("shown live");

  // The officer sees how many voted, live, and no counts.
  const results = single.getByRole("list", { name: "Results" });
  await expect(single.getByTestId("voter-count")).toHaveText("1 voter");
  await expect(single.getByText("Results show when voting closes.")).toBeVisible();
  await expect(results).toHaveCount(0);
  await expect(single).not.toContainText("%");
  await expect(single.getByRole("switch")).toHaveCount(0); // too late to make it live
  for (const who of [ada.fullName, "Ada", ada.uniqname]) await expect(panel).not.toContainText(who);

  // Another member votes: the counts update without a reload.
  const benClient = await clientAs(ben);
  const benPoll = ((await benClient.rpc("my_open_polls")).data as { poll_id: string; options: { id: string; text: string }[] }[])[0];
  const tycoon = benPoll.options.find((o) => o.text === "Tycoon")!.id;
  expect((await benClient.rpc("vote_event_poll", { p_poll_id: benPoll.poll_id, p_option_ids: [tycoon] })).error).toBeNull();
  await expect(single.getByTestId("voter-count")).toHaveText("2 voters");
  await expect(results).toHaveCount(0);

  // One vote each; members can't read results.
  const again = await benClient.rpc("vote_event_poll", { p_poll_id: benPoll.poll_id, p_option_ids: [tycoon] });
  expect(again.error?.message).toBe("You already voted in this poll");
  expect((await benClient.rpc("event_poll_results", { p_poll_id: benPoll.poll_id })).error).not.toBeNull();
  expect((await benClient.from("event_polls").select("id")).data).toEqual([]);
  // Members of other events see nothing and can't vote.
  const calClient = await clientAs(elsewhere);
  expect((await calClient.rpc("my_open_polls")).data).toEqual([]);
  expect((await calClient.rpc("vote_event_poll", { p_poll_id: benPoll.poll_id, p_option_ids: [tycoon] })).error).not.toBeNull();

  // Done: the popup goes, and doesn't come back after a reload.
  await popup.getByRole("button", { name: "Done" }).click();
  await expect(popup).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: /Event Check-In/ })).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(popup).toHaveCount(0);

  // One open poll at a time.
  const multi = await createPoll(officer, {
    question: "Which snacks?",
    kind: "Multiple choice",
    options: ["Chips", "Pizza", "Fruit", "Cookies"],
    maxPicks: "Up to 2",
  });
  await expect(multi.getByRole("button", { name: "Open" })).toBeDisabled();
  await expect(multi.getByText("Close the open poll to open this one.")).toBeVisible();
  await closePoll(single);
  await expect(single.getByText("Closed", { exact: true })).toBeVisible();
  // Two voters: too few for results. And it can't be re-opened.
  await expect(single.getByText(/Fewer than 5 people voted/)).toBeVisible();
  await expect(single).not.toContainText("%");
  await expect(single.getByRole("button", { name: "Re-open" })).toHaveCount(0);

  // This one shows results live: off by default, turned on before it opens.
  const live = multi.getByRole("switch", { name: /^Show results live/ });
  await expect(live).not.toBeChecked();
  await live.click();
  await expect(live).toBeChecked();
  await expect(live).toBeEnabled();
  await openPoll(multi, "Show live");

  // Multiple choice: checkboxes, up to 2.
  const snacks = page.getByRole("dialog", { name: "Which snacks?" });
  await expect(snacks).toBeVisible();
  await expect(snacks.getByText("Pick up to 2.")).toBeVisible();
  await expect(snacks).toContainText("Results are shown live once 5 people have voted."); // before they vote
  await expect(snacks.getByRole("checkbox")).toHaveCount(4);
  await snacks.getByRole("checkbox", { name: "Pizza" }).check();
  await snacks.getByRole("checkbox", { name: "Cookies" }).check();
  await expect(snacks.getByRole("checkbox", { name: "Chips" })).toBeDisabled();
  await expect(snacks.getByRole("checkbox", { name: "Fruit" })).toBeDisabled();
  await snacks.getByRole("button", { name: "Vote" }).click();
  await expect(snacks.getByText("Vote received")).toBeVisible();
  await expectNoResults(page);

  const multiResults = multi.getByRole("list", { name: "Results" });
  for (const u of extras) await vote(u, "Pizza");
  await expect(multi.getByTestId("voter-count")).toHaveText("4 voters");
  await expect(multi.getByText("Results show once 5 people have voted.")).toBeVisible();
  await expect(multiResults).toHaveCount(0);

  // The database refuses 3 picks over a max of 2.
  const benMulti = ((await benClient.rpc("my_open_polls")).data as { poll_id: string; options: { id: string }[] }[])[0];
  const three = await benClient.rpc("vote_event_poll", { p_poll_id: benMulti.poll_id, p_option_ids: benMulti.options.slice(0, 3).map((o) => o.id) });
  expect(three.error?.message).toBe("Pick up to 2 options");

  // The fifth voter: the bars appear, during voting, without a reload.
  await vote(ben, "Chips", "Cookies");
  await expect(multiResults.getByRole("listitem").filter({ hasText: "Pizza" })).toContainText("4 · 80%");
  await expect(multiResults.getByRole("listitem").filter({ hasText: "Cookies" })).toContainText("2 · 40%");
  await expect(multiResults.getByRole("listitem").filter({ hasText: "Chips" })).toContainText("1 · 20%");
  await expect(multiResults.getByRole("listitem").filter({ hasText: "Fruit" })).toContainText("0 · 0%");
  await expect(multiResults.locator("[data-leader]")).toHaveCount(1);
  await expect(multi).toContainText("Percentages are of voters, so they can add up to more than 100%.");
  // The original order, always.
  await expect(multiResults.getByRole("listitem")).toHaveText([/^Chips/, /^Pizza/, /^Fruit/, /^Cookies/]);

  // Close: the popup disappears live.
  await closePoll(multi);
  await expect(snacks).toHaveCount(0);

  // Delete, after a confirm step.
  await single.getByRole("button", { name: /^Delete the poll/ }).click();
  const confirm = officer.getByRole("dialog", { name: /Delete this poll and its 2 votes/ });
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(officer.getByRole("article", { name: "Best map tonight?" })).toHaveCount(0);

  await officer.close();
});

test("quiz and rating polls: projector hides results until shown; Reveal answer → green on the projector, Correct!/Not quite on phones", async ({ page, browser }) => {
  const event = await createEvent({ open: true, title: "Quiz Night" });
  const ada = await createUser({ fullName: "Ada Quizzer" });
  const ben = await createUser({ fullName: "Ben Quizzer" });
  for (const u of [ada, ben]) expect(await checkInAs(u, event.code)).toBe("ok");
  const extras = await threeMore(event.code);

  const officer = await browser.newPage();
  await signIn(officer, SEEDED.officer, `/officer/events/${event.id}?tab=polls`);
  const quiz = await createPoll(officer, { question: "What year did Roblox launch?", kind: "Quiz", options: ["2004", "2006", "2010"], correct: 1 });
  await expect(quiz.getByText("Correct answer")).toBeVisible(); // officers see which one
  await openPoll(quiz);

  // Two members vote in their popups: one right, one wrong.
  await signIn(page, ada, "/play");
  const benPage = await browser.newPage();
  await signIn(benPage, ben, "/checkin");
  const adaPopup = page.getByRole("dialog", { name: "What year did Roblox launch?" });
  const benPopup = benPage.getByRole("dialog", { name: "What year did Roblox launch?" });
  await expect(adaPopup).toContainText("Live quiz · Quiz Night");
  await adaPopup.getByRole("radio", { name: "2006" }).check();
  await adaPopup.getByRole("button", { name: "Vote" }).click();
  await expect(adaPopup.getByText("Vote received")).toBeVisible();
  await benPopup.getByRole("radio", { name: "2010" }).check();
  await benPopup.getByRole("button", { name: "Vote" }).click();
  await expect(benPopup.getByText("Vote received")).toBeVisible();
  for (const u of extras) await vote(u, "2006");
  // Before the reveal, nothing about the answer reached either phone.
  const adaClient = await clientAs(ada);
  const before = (await adaClient.rpc("my_open_polls")).data as { correct_option_id: string | null; revealed: boolean }[];
  expect(before[0]).toMatchObject({ correct_option_id: null, revealed: false });
  await expect(page.locator("body")).not.toContainText(/correct/i);

  // Projector: the options, results hidden until Show results.
  const projector = await browser.newPage();
  await signIn(projector, SEEDED.officer, `/officer/events/${event.id}/polls/${pollIdOf(await quiz.getByRole("link", { name: "Present", exact: true }).getAttribute("href"))}`);
  const main = projector.getByRole("main");
  await expect(main.getByRole("heading", { level: 1, name: "What year did Roblox launch?" })).toBeVisible();
  await expect(main.getByRole("list", { name: "Options" }).getByRole("listitem")).toHaveText(["2004", "2006", "2010"]);
  await expect(main.getByText("Voting is open.", { exact: true })).toBeVisible();
  await expect(main.getByRole("list", { name: "Results" })).toHaveCount(0);
  await expect(main).not.toContainText("%");
  await expect(main.locator("[data-correct]")).toHaveCount(0);

  await main.getByRole("button", { name: "Show results" }).click();
  const bars = main.getByRole("list", { name: "Results" });
  await expect(main.getByTestId("voter-count")).toHaveText("5 voters");
  await expect(main.getByText("Results show when voting closes.")).toBeVisible();
  await expect(bars).toHaveCount(0);
  await expect(main.locator("[data-correct]")).toHaveCount(0); // not until the reveal

  // Reveal: green with a check on the projector; Correct!/Not quite on phones.
  await main.getByRole("button", { name: "Reveal answer" }).click();
  await expect(bars.locator("[data-correct]")).toHaveCount(1);
  await expect(bars.getByRole("listitem").filter({ hasText: "2006" })).toContainText("4 · 80%");
  await expect(bars.locator("[data-correct]")).toContainText("2006");
  await expect(bars.locator("[data-correct]")).toContainText("Correct");
  await expect(adaPopup.getByText("Correct!")).toBeVisible();
  await expect(adaPopup).toContainText("The answer: 2006");
  await expect(benPopup.getByText("Not quite")).toBeVisible();
  await expect(benPopup).toContainText("The answer: 2006");
  await expectNoResults(page);
  await expectNoResults(benPage);
  await expect(quiz.getByText("Answer revealed")).toBeVisible();

  // Hide results: the options again, the answer still green.
  await main.getByRole("button", { name: "Hide results" }).click();
  await expect(main.getByRole("list", { name: "Results" })).toHaveCount(0);
  await expect(main.getByRole("list", { name: "Options" }).locator("[data-correct]")).toHaveText("2006");

  // Close the quiz right after: voters keep the feedback until they're done with it.
  await closePoll(quiz);
  await expect(quiz.getByText("Closed", { exact: true })).toBeVisible();
  // Closed: "Present results" is the one projector button, and it opens on the results, also from the old Present address.
  await expect(quiz.getByRole("link", { name: "Present", exact: true })).toHaveCount(0);
  const resultsUrl = new URL(projector.url()).pathname;
  await expect(quiz.getByRole("link", { name: "Present results" })).toHaveAttribute("href", resultsUrl);
  await projector.goto(resultsUrl.replace("/polls/", "/present/poll/"));
  await expect(projector).toHaveURL(new RegExp(`${resultsUrl}$`));
  await expect(bars.getByRole("listitem").filter({ hasText: "2006" })).toContainText("4 · 80%");
  await expect(main.getByRole("button", { name: "Hide results" })).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(adaPopup.getByText("Correct!")).toBeVisible();
  await adaPopup.getByRole("button", { name: "Done" }).click();
  await expect(adaPopup).toHaveCount(0);
  await expect(benPopup.getByText("Not quite")).toBeVisible();

  // Rating: members tap stars; officers get the average.
  const rating = await createPoll(officer, { question: "Rate tonight", kind: "Rating" });
  await openPoll(rating);
  const ratePopup = page.getByRole("dialog", { name: "Rate tonight" });
  await expect(ratePopup.getByRole("radio")).toHaveCount(5);
  // Tap the 4th star (the radio buttons are drawn as stars).
  await ratePopup.getByTestId("rating-stars").locator("label").nth(3).click();
  await expect(ratePopup.getByRole("radio", { name: "4 stars" })).toBeChecked();
  await expect(ratePopup.getByTestId("rating-stars").locator("svg.fill-maize")).toHaveCount(4);
  await ratePopup.getByRole("button", { name: "Vote" }).click();
  await expect(ratePopup.getByText("Vote received")).toBeVisible();
  // Ben never tapped Done on the quiz: the poll he can vote in takes over.
  const benRate = benPage.getByRole("dialog", { name: "Rate tonight" });
  await benRate.getByTestId("rating-stars").locator("label").nth(4).click();
  await benRate.getByRole("button", { name: "Vote" }).click();
  await expect(benRate.getByText("Vote received")).toBeVisible();
  await expect(rating.getByTestId("voter-count")).toHaveText("2 voters");
  await expect(rating.getByTestId("rating-average")).toHaveCount(0);
  await vote(extras[0], "5 stars");
  await vote(extras[1], "5 stars");
  await vote(extras[2], "4 stars");
  await closePoll(rating);
  await expect(rating.getByTestId("rating-average")).toContainText("4.6");
  await expectNoResults(page);

  await projector.close();
  await benPage.close();
  await officer.close();
});

test("a quiz closed before the reveal, or while a phone is away, still tells voters; an event that's over stops its polls", async ({ page, browser }) => {
  const event = await createEvent({ open: true, title: "Late Reveal Night" });
  const ada = await createUser({ fullName: "Ada Late" });
  expect(await checkInAs(ada, event.code)).toBe("ok");
  const officer = await browser.newPage();
  await signIn(officer, SEEDED.officer, `/officer/events/${event.id}?tab=polls`);
  const quiz = await createPoll(officer, { question: "How many sides on a cube?", kind: "Quiz", options: ["6", "8"], correct: 0 });
  await openPoll(quiz);
  await signIn(page, ada, "/checkin");
  const popup = page.getByRole("dialog", { name: "How many sides on a cube?" });
  await popup.getByRole("radio", { name: "6" }).check();
  await popup.getByRole("button", { name: "Vote" }).click();
  await expect(popup.getByText("Vote received")).toBeVisible();

  await closePoll(quiz);
  await expect(popup).toHaveCount(0);
  await quiz.getByRole("button", { name: "Reveal answer" }).click();
  await expect(popup.getByText("Correct!")).toBeVisible();
  // The pick is in this tab only, and forgotten once they've seen the answer.
  const stored = () => page.evaluate(() => ({ tab: sessionStorage.getItem("quiz-picks"), device: localStorage.getItem("live-poll-picks") }));
  expect((await stored()).tab).toContain("[");
  expect((await stored()).device).toBeNull();
  await popup.getByRole("button", { name: "Done" }).click();
  await expect(popup).toHaveCount(0);
  expect((await stored()).tab).not.toContain("[");
  await page.reload();
  await expect(page.getByRole("heading", { name: /Event Check-In/ })).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(popup).toHaveCount(0);

  // A poll left open when the event is over: gone from the phone, by its regular re-read.
  const left = await createPoll(officer, { question: "Still going?", kind: "Single choice", options: ["Yes", "No"] });
  await openPoll(left);
  const leftPopup = page.getByRole("dialog", { name: "Still going?" });
  await expect(leftPopup).toBeVisible();
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  await updateEvent(event.id, { starts_at: ago(180), ends_at: ago(61) });
  await expect(leftPopup).toHaveCount(0, { timeout: 40_000 });
  // Officers are told why a new one won't open.
  await left.getByRole("button", { name: "Close" }).click();
  await left.getByRole("button", { name: "Re-open" }).click();
  await left.getByRole("dialog").getByRole("button", { name: "After voting" }).click();
  await expect(left.getByRole("alert")).toHaveText("This event is over, so members won't see polls.");
  await officer.close();
});
