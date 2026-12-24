// 20. Live questions: an officer asks; a checked-in member gets the popup
//     right away and sends one anonymous answer; the officer sees it live; Show
//     puts it on the projector view; a second answer is refused; Close removes
//     the popup for everyone, live.
import { admin, checkInAs, clientAs, createEvent, createUser, SEEDED } from "./support/db";
import { expect, signIn, test } from "./support/fixtures";

test("officer asks → member answers in the popup → officer sees it live → Show → projector; Close removes the popup", async ({ page, browser }) => {
  const event = await createEvent({ open: true, title: "Question Night" });
  const ada = await createUser({ fullName: "Ada Answerer", nickname: "Ada" });
  const ben = await createUser({ fullName: "Ben Answerer" });
  const late = await createUser({ fullName: "Lee Lately" });
  const elsewhere = await createUser({ fullName: "Cal Elsewhere" });
  const other = await createEvent({ open: true, title: "Other Night" });
  for (const u of [ada, ben, late]) expect(await checkInAs(u, event.code)).toBe("ok");
  expect(await checkInAs(elsewhere, other.code)).toBe("ok");

  // The member is on the Check In tab; nothing to answer yet.
  await signIn(page, ada, "/checkin");
  await expect(page.getByRole("heading", { name: /Event Check-In/ })).toBeVisible();
  const popup = page.getByRole("dialog", { name: "What should we build next?" });
  await expect(popup).toHaveCount(0);

  // The officer asks.
  const officer = await browser.newPage();
  await signIn(officer, SEEDED.officer, `/officer/events/${event.id}?tab=questions`);
  const panel = officer.getByRole("region", { name: "Live questions" });
  await panel.getByLabel("Question", { exact: true }).fill("  What should   we build next? ");
  await expect(panel.getByText("31 / 140")).toBeVisible();
  await panel.getByRole("button", { name: "Ask" }).click();
  await expect(panel.getByText(/^Open · asked/)).toBeVisible();
  await expect(panel.getByRole("heading", { name: "What should we build next?" })).toBeVisible();
  const adaClient = await clientAs(ada);
  const open = (await adaClient.rpc("my_open_questions")).data as { question_id: string; answered: boolean }[];
  expect(open).toHaveLength(1);
  const questionId = open[0].question_id;

  // The popup appears right away, without a reload.
  await expect(popup).toBeVisible();
  await expect(popup).toContainText("Live question · Question Night");
  const box = popup.getByLabel("Your answer");
  await box.fill("x".repeat(60));
  await expect(box).toHaveValue("x".repeat(50)); // 50 characters at most
  await expect(popup.getByText("50 / 50")).toBeVisible();
  await box.fill("An obby <b>with lava</b>");
  await expect(popup.getByText("24 / 50")).toBeVisible();
  await popup.getByRole("button", { name: "Send" }).click();
  await expect(popup.getByText("Sent! Thanks.")).toBeVisible();
  await popup.getByRole("button", { name: "Done" }).click();
  await expect(popup).toHaveCount(0);

  // The officer sees it live, as plain text, with nobody's name on it.
  const answers = panel.getByRole("list", { name: "Answers, newest first" });
  await expect(answers.getByText("An obby <b>with lava</b>", { exact: true })).toBeVisible();
  await expect(panel.locator("b")).toHaveCount(0);
  for (const who of [ada.fullName, "Ada", ada.uniqname]) await expect(panel).not.toContainText(who);

  // Another member answers; newest first.
  const benClient = await clientAs(ben);
  expect((await benClient.rpc("answer_event_question", { p_question_id: questionId, p_text: "Racing" })).error).toBeNull();
  await expect(answers.getByRole("listitem").first()).toContainText("Racing");
  await expect(panel.getByText("2 answers")).toBeVisible();

  // A second answer from the same member is refused, and the popup doesn't ask again.
  const again = await adaClient.rpc("answer_event_question", { p_question_id: questionId, p_text: "Changed my mind" });
  expect(again.error?.message).toBe("You already answered this question");
  await page.reload();
  await expect(page.getByRole("heading", { name: /Event Check-In/ })).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(popup).toHaveCount(0);

  // Members of other events see nothing and can't answer.
  const calClient = await clientAs(elsewhere);
  expect((await calClient.rpc("my_open_questions")).data).toEqual([]);
  expect((await calClient.rpc("answer_event_question", { p_question_id: questionId, p_text: "Me too" })).error).not.toBeNull();

  // Projector: only what an officer tapped Show, live.
  const projector = await browser.newPage();
  await signIn(projector, SEEDED.officer, `/officer/events/${event.id}/answers`);
  await expect(projector.getByRole("heading", { level: 1, name: "What should we build next?" })).toBeVisible();
  await expect(projector.getByText("Answers you tap Show on appear here.")).toBeVisible();
  const onScreen = projector.getByRole("list", { name: "Answers on screen" });
  await answers.getByRole("listitem").filter({ hasText: "An obby" }).getByRole("button", { name: "Show" }).click();
  await expect(onScreen.getByText("An obby <b>with lava</b>", { exact: true })).toBeVisible();
  await expect(onScreen).not.toContainText("Racing");
  await expect(answers.getByRole("listitem").filter({ hasText: "An obby" })).toContainText("On the projector");
  // Hide takes it off.
  await answers.getByRole("listitem").filter({ hasText: "An obby" }).getByRole("button", { name: "Hide" }).click();
  await expect(projector.getByText("An obby <b>with lava</b>")).toHaveCount(0);
  await answers.getByRole("listitem").filter({ hasText: "Racing" }).getByRole("button", { name: "Show" }).click();
  await expect(onScreen.getByText("Racing", { exact: true })).toBeVisible();

  // A member who opens the tab later (here, Play) while it's open sees the popup.
  await page.bringToFront(); // the officer and projector windows opened after it
  await signIn(page, late, "/play");
  await expect(popup).toBeVisible();
  await expect(popup.getByLabel("Your answer")).toBeFocused();

  // Close: the popup disappears live; the question moves to Past questions with its answers.
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(popup).toHaveCount(0);
  await expect(panel.getByText(/^Open · asked/)).toHaveCount(0);
  await expect(panel.getByLabel("Question", { exact: true })).toBeVisible(); // ready for the next one
  const past = panel.getByRole("article", { name: "What should we build next?" });
  await expect(past).toContainText("2 answers");
  await past.getByText("Show answers").click();
  await expect(past.getByText("Racing", { exact: true })).toBeVisible();
  expect((await clientAs(late).then((c) => c.rpc("answer_event_question", { p_question_id: questionId, p_text: "Late" }))).error?.message).toBe(
    "This question is closed",
  );

  await projector.close();
  await officer.close();
});

test("officer deletes a question: confirm step, answers gone, the popup and projector clear live", async ({ page, browser }) => {
  const event = await createEvent({ open: true, title: "Delete Night" });
  const mia = await createUser({ fullName: "Mia Popup" });
  const ben = await createUser({ fullName: "Ben Answers" });
  for (const u of [mia, ben]) expect(await checkInAs(u, event.code)).toBe("ok");

  // The member is on the Check In tab.
  await signIn(page, mia, "/checkin");
  await expect(page.getByRole("heading", { name: /Event Check-In/ })).toBeVisible();
  const popup = page.getByRole("dialog", { name: "Which game should we play?" });

  // The officer asks; Ben answers; the answer goes on the projector.
  const officer = await browser.newPage();
  await signIn(officer, SEEDED.officer, `/officer/events/${event.id}?tab=questions`);
  const panel = officer.getByRole("region", { name: "Live questions" });
  await panel.getByLabel("Question", { exact: true }).fill("Which game should we play?");
  await panel.getByRole("button", { name: "Ask" }).click();
  await expect(popup).toBeVisible();
  const benClient = await clientAs(ben);
  const questionId = ((await benClient.rpc("my_open_questions")).data as { question_id: string }[])[0].question_id;
  expect((await benClient.rpc("answer_event_question", { p_question_id: questionId, p_text: "Tower defense" })).error).toBeNull();
  const answers = panel.getByRole("list", { name: "Answers, newest first" });
  await answers.getByRole("listitem").filter({ hasText: "Tower defense" }).getByRole("button", { name: "Show" }).click();
  const projector = await browser.newPage();
  await signIn(projector, SEEDED.officer, `/officer/events/${event.id}/answers`);
  await expect(projector.getByRole("heading", { level: 1, name: "Which game should we play?" })).toBeVisible();
  await expect(projector.getByRole("list", { name: "Answers on screen" })).toContainText("Tower defense");

  // Delete → a confirm step; Cancel keeps it.
  const del = panel.getByRole("button", { name: "Delete the question: Which game should we play?" });
  await del.click();
  const confirm = officer.getByRole("dialog", { name: "Delete this question and its 1 answer?" });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("This can't be undone.");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(panel.getByRole("heading", { name: "Which game should we play?" })).toBeVisible();
  await expect(popup).toBeVisible();

  // Delete for real: gone from the officer page, the member's popup and the projector, live.
  await del.click();
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(panel.getByRole("heading", { name: "Which game should we play?" })).toHaveCount(0);
  await expect(panel.getByLabel("Question", { exact: true })).toBeVisible(); // ready for the next one
  await expect(popup).toHaveCount(0);
  await expect(projector.getByRole("heading", { level: 1, name: "No question yet" })).toBeVisible();
  await expect(projector.getByText("Tower defense")).toHaveCount(0);
  expect((await admin.from("event_questions").select("id").eq("id", questionId)).data).toEqual([]);
  expect((await admin.from("question_answers").select("id").eq("question_id", questionId)).data).toEqual([]);
  expect((await benClient.rpc("delete_event_question", { p_question_id: questionId })).error).not.toBeNull(); // members can't

  // A past question can be deleted too.
  await panel.getByLabel("Question", { exact: true }).fill("Pizza or tacos?");
  await panel.getByRole("button", { name: "Ask" }).click();
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  // Wait until it's closed: the open card has the same name until then.
  await expect(panel.getByText(/^Open · asked/)).toHaveCount(0);
  const past = panel.getByRole("article", { name: "Pizza or tacos?" });
  await expect(past).toContainText("0 answers");
  await past.getByRole("button", { name: "Delete the question: Pizza or tacos?" }).click();
  await officer.getByRole("dialog", { name: "Delete this question and its 0 answers?" }).getByRole("button", { name: "Delete" }).click();
  await expect(past).toHaveCount(0);
  expect((await admin.from("event_questions").select("id").eq("event_id", event.id)).data).toEqual([]);

  await projector.close();
  await officer.close();
});
