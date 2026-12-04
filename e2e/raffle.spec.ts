// 19. Raffle: an officer makes a wheel on the event page, spins it on the
//     projector (the server picks; the page only animates to it), reveals the
//     winner's full name, marks a no-show "not here" and redraws (they're off
//     that wheel; a new wheel puts them back in), and sees every draw listed. Only checked-in regular members are ever on the wheel.
//     Over 30 entrants it's a name reel. Desktop: it's a projector screen.
import { admin, checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname, type TestUser } from "./support/db";
import { expect, signIn, test } from "./support/fixtures";

test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== "desktop", "projector screen: desktop"));

type Draw = { winner_user_id: string; status: string; drawn_by: string };
async function drawsOn(wheelId: string): Promise<Draw[]> {
  const { data, error } = await admin
    .from("raffle_draws")
    .select("winner_user_id, status, drawn_by")
    .eq("wheel_id", wheelId)
    .order("drawn_at");
  if (error) throw new Error(error.message);
  return data as Draw[];
}

test("officer runs a raffle: spin, reveal the full name, not here → draw again, every draw listed", async ({ page }) => {
  const event = await createEvent({ open: true, title: "Raffle Night" });
  const ann = await createUser({ fullName: "Annabelle Quigley" });
  const bo = await createUser({ fullName: "Bo Rasmussen" });
  const cy = await createUser({ fullName: "Cyrus Tanaka", nickname: "Cy" });
  const away = await createUser({ fullName: "Nadia Elsewhere" }); // never checks in
  const officer = await userByUniqname(SEEDED.officer);
  const owner = await userByUniqname(SEEDED.owner);
  for (const u of [ann, bo, cy, officer, owner]) expect(await checkInAs(u, event.code)).toBe("ok");
  const members: TestUser[] = [ann, bo, cy];
  const short: Record<string, string> = { [ann.id]: "Annabelle Q.", [bo.id]: "Bo R.", [cy.id]: "Cyrus T." };
  const full: Record<string, string> = { [ann.id]: ann.fullName, [bo.id]: bo.fullName, [cy.id]: cy.fullName };
  const idOf = (name: string) => Object.keys(short).find((id) => short[id] === name)!;

  // Event page: make a wheel.
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}`);
  const raffle = page.getByRole("region", { name: "Raffle" });
  await raffle.getByLabel("Wheel name").fill("  Robux   gift card ");
  await raffle.getByRole("button", { name: "Create wheel" }).click();
  await expect(raffle.getByRole("heading", { name: "Robux gift card" })).toBeVisible();
  await expect(raffle.getByText("3 in the draw · 0 winners")).toBeVisible();
  await expect(raffle.getByLabel("Wheel name")).toHaveValue("");

  // Projector: only the three checked-in members, as "First L.".
  await raffle.getByRole("link", { name: "Open the Robux gift card wheel on the projector" }).click();
  await expect(page).toHaveURL(new RegExp(`/officer/events/${event.id}/raffle/[0-9a-f-]{36}$`));
  const wheelId = page.url().split("/").pop()!;
  await expect(page.getByRole("heading", { level: 1, name: "Robux gift card" })).toBeVisible();
  await expect(page.getByRole("main").getByText("Raffle Night")).toBeVisible();
  await expect(page.getByTestId("entrant-count")).toHaveText("3");
  const wheel = page.getByTestId("raffle-wheel");
  for (const name of Object.values(short)) await expect(wheel).toContainText(name);
  // innerText: what is on screen (Next keeps the previous page mounted, hidden).
  const screen = await page.getByRole("main").innerText();
  for (const hidden of [ann.fullName, "Quigley", away.fullName, officer.fullName, owner.fullName, ann.uniqname, "@umich.edu", "Cy "]) {
    expect(screen, `nothing on the projector shows ${hidden}`).not.toContain(hidden);
  }

  // Spin, with the full animation. The page shows the winner the server recorded.
  await page.getByRole("button", { name: "Spin", exact: true }).click();
  await expect(page.getByText("Spinning…")).toBeVisible();
  const winner = page.getByRole("button", { name: /^(Annabelle Q\.|Bo R\.|Cyrus T\.)$/ });
  await expect(winner).toBeVisible({ timeout: 15_000 });
  const first = idOf((await winner.textContent())!);
  expect(await drawsOn(wheelId)).toEqual([{ winner_user_id: first, status: "won", drawn_by: officer.id }]);

  // Click the name: their full name.
  await expect(page.getByTestId("full-name")).toHaveCount(0);
  await winner.click();
  await expect(page.getByTestId("full-name")).toHaveText(full[first]);

  // From here, reduced motion: the winner shows at once, no spinning.
  await page.emulateMedia({ reducedMotion: "reduce" });

  // Not here: skipped (not a win), and someone else is drawn straight away.
  await page.getByRole("button", { name: "Not here? Draw again" }).click();
  await expect(winner).not.toHaveText(short[first]);
  await expect(page.getByText("Spinning…")).toHaveCount(0);
  await expect(page.getByTestId("full-name")).toHaveCount(0);
  const second = idOf((await winner.textContent())!);
  expect(second).not.toBe(first);
  await expect.poll(() => drawsOn(wheelId)).toEqual([
    { winner_user_id: first, status: "skipped", drawn_by: officer.id },
    { winner_user_id: second, status: "won", drawn_by: officer.id },
  ]);
  // The skipped member is off this wheel: one left (the third member).
  await expect(page.getByTestId("entrant-count")).toHaveText("1");
  await expect(wheel).not.toContainText(short[first]);

  // Spin once more: the third member wins, then the wheel is empty. The
  // skipped member is never drawn again here.
  await page.getByRole("button", { name: "Spin again" }).click();
  await expect(winner).not.toHaveText(short[second]);
  await expect(winner).not.toHaveText(short[first]);
  await expect(page.getByTestId("entrant-count")).toHaveText("0");
  await expect(page.getByRole("button", { name: "Spin again" })).toBeDisabled();
  const won = (await drawsOn(wheelId)).filter((d) => d.status === "won").map((d) => d.winner_user_id);
  expect([...won].sort()).toEqual(members.map((m) => m.id).filter((id) => id !== first).sort());

  // Back on the event page: every draw, with full names, result, officer and time.
  await page.getByRole("link", { name: "Exit" }).click();
  await expect(raffle.getByText("0 in the draw · 2 winners")).toBeVisible();
  const rows = raffle.getByRole("table", { name: "Draws on the Robux gift card wheel" }).getByRole("row");
  await expect(rows).toHaveCount(4); // header + 3 draws
  await expect(rows.filter({ hasText: "Skipped (not here)" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "Skipped (not here)" })).toContainText(full[first]);
  await expect(rows.filter({ hasText: /Won/ })).toHaveCount(2);
  for (const m of members) await expect(rows.filter({ hasText: m.fullName }).first()).toBeVisible();
  await expect(rows.nth(1)).toContainText(officer.fullName);
  await expect(rows.nth(1)).toContainText(/\d{1,2}:\d{2} [AP]M/);

  // A new wheel starts fresh: all three are back in, the member marked not here too.
  await raffle.getByLabel("Wheel name").fill("Grand prize");
  await raffle.getByRole("button", { name: "Create wheel" }).click();
  const grand = raffle.getByRole("article").filter({ hasText: "Grand prize" });
  await expect(grand).toContainText("3 in the draw · 0 winners");

  // Rename it.
  await grand.getByRole("button", { name: "Rename the Grand prize wheel" }).click();
  await grand.getByLabel("New name for Grand prize").fill("  Grand   prize 2026 ");
  await grand.getByRole("button", { name: "Save" }).click();
  await expect(raffle.getByRole("heading", { name: "Grand prize 2026" })).toBeVisible();

  // A wheel with winners can't be deleted: a clear message, and it stays.
  page.once("dialog", (d) => d.accept());
  await raffle.getByRole("button", { name: "Delete the Robux gift card wheel" }).click();
  await expect(raffle.getByRole("alert")).toContainText("Someone has already won this wheel, so it can't be deleted.");
  await expect(raffle.getByRole("heading", { name: "Robux gift card" })).toBeVisible();

  // One nobody has won can.
  page.once("dialog", (d) => d.accept());
  await raffle.getByRole("button", { name: "Delete the Grand prize 2026 wheel" }).click();
  await expect(raffle.getByRole("heading", { name: "Grand prize 2026" })).toHaveCount(0);
  expect((await admin.from("raffle_wheels").select("name").eq("event_id", event.id)).data).toEqual([{ name: "Robux gift card" }]);
});

test("over 30 entrants: a name reel that stops on the server's winner", async ({ page }) => {
  const event = await createEvent({ title: "Big Raffle Night" });
  const users = await Promise.all(Array.from({ length: 31 }, (_, i) => createUser({ fullName: `Reel${i} Person${i}` })));
  const { error } = await admin.from("attendance").insert(users.map((u) => ({ event_id: event.id, user_id: u.id })));
  expect(error).toBeNull();
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  const { data: wheelId, error: wheelError } = await officer.rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Big prize" });
  expect(wheelError).toBeNull();

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/raffle/${wheelId}`);
  await expect(page.getByTestId("entrant-count")).toHaveText("31");
  await expect(page.getByTestId("raffle-reel")).toBeVisible();
  await expect(page.getByTestId("raffle-wheel")).toHaveCount(0);

  const winner = page.getByRole("button", { name: /^Reel\d+ P\.$/ });
  const recorded = async () => {
    const draws = await drawsOn(wheelId as string);
    const u = users.find((x) => x.id === draws.at(-1)?.winner_user_id)!;
    return `${u.fullName.split(" ")[0]} P.`;
  };

  // Animated: the reel scrolls, then stops on the winner.
  await page.getByRole("button", { name: "Spin", exact: true }).click();
  await expect(page.getByText("Spinning…")).toBeVisible();
  await expect(winner).toBeVisible({ timeout: 15_000 });
  await expect(winner).toHaveText(await recorded());
  const reelMiddle = page.getByTestId("raffle-reel").locator("li").nth(40);
  await expect(reelMiddle).toHaveText(await recorded());
  await expect(page.getByTestId("entrant-count")).toHaveText("30");

  // Reduced motion: the winner at once.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const before = await winner.textContent();
  await page.getByRole("button", { name: "Spin again" }).click();
  await expect(winner).not.toHaveText(before!, { timeout: 3_000 });
  await expect(page.getByText("Spinning…")).toHaveCount(0);
  await expect(winner).toHaveText(await recorded());
});

test("members and visitors can't open a raffle wheel", async ({ page }) => {
  const event = await createEvent();
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  const { data: wheelId } = await officer.rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Secret prize" });
  const url = `/officer/events/${event.id}/raffle/${wheelId}`;

  await signIn(page, SEEDED.member, url);
  await expect(page.getByRole("heading", { name: "Officers only" })).toBeVisible();
  await expect(page.getByText("Secret prize")).toHaveCount(0);

  await page.context().clearCookies();
  await page.goto(url);
  await expect(page).toHaveURL(/\/login\?next=/);
});
