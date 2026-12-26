// 19. Raffle: an officer makes a wheel on the event page, spins it on the
//     projector (the server picks; the page only animates to it), reveals the
//     winner's full name, marks a no-show "not here" and redraws (they're off
//     that wheel; a new wheel puts them back in), and sees every draw listed. Only checked-in regular members are ever on the wheel.
//     Over 30 entrants the slices have no names and a big name box shows the
//     one at the pointer. Desktop: it's a projector screen.
import { admin, checkInAs, clientAs, createEvent, createUser, SEEDED, userByUniqname, type TestUser } from "./support/db";
import type { Page } from "@playwright/test";
import { expect, signIn, test } from "./support/fixtures";

test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== "desktop", "projector screen: desktop"));

type Draw = { winner_user_id: string; status: string; drawn_by: string };
/** The name of the slice under the pointer (the wheel's top). */
async function atPointer(page: Page): Promise<string | null> {
  return page.getByTestId("raffle-wheel").evaluate((svg) => {
    const r = svg.getBoundingClientRect();
    const hit = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height * 0.1);
    return hit.find((el) => el.closest("[data-name]"))?.closest("[data-name]")?.getAttribute("data-name") ?? null;
  });
}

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
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=raffle`);
  const raffle = page.getByRole("region", { name: "Raffle" });
  await raffle.getByLabel("Wheel name").fill("  Robux   gift card ");
  await raffle.getByRole("button", { name: "Create wheel" }).click();
  await expect(raffle.getByRole("heading", { name: "Robux gift card" })).toBeVisible();
  await expect(raffle.getByText("3 in the draw · 0 winners")).toBeVisible();
  await expect(raffle.getByLabel("Wheel name")).toHaveValue("");

  // Projector: only the three checked-in members, as "First L.".
  await raffle.getByRole("link", { name: "Open wheel Robux gift card on the projector" }).click();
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

  await expect(page.getByTestId("skip-count")).toHaveText("0 skipped");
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
  await expect(page.getByTestId("skip-count")).toHaveText("1 skipped");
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

test("over 30 entrants: unlabeled maize-and-blue slices, a name ticker above the wheel that follows the pointer and becomes the winner", async ({ page }) => {
  const event = await createEvent({ title: "Big Raffle Night" });
  const users = await Promise.all(Array.from({ length: 32 }, (_, i) => createUser({ fullName: `Big${i} Person${i}` })));
  const { error } = await admin.from("attendance").insert(users.map((u) => ({ event_id: event.id, user_id: u.id })));
  expect(error).toBeNull();
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  const { data: wheelId, error: wheelError } = await officer.rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Big prize" });
  expect(wheelError).toBeNull();

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/raffle/${wheelId}`);
  await expect(page.getByTestId("entrant-count")).toHaveText("32");
  const wheel = page.getByTestId("raffle-wheel");
  const box = page.getByTestId("wheel-name");
  await expect(wheel).toBeVisible();
  // Too many to label: no names on the slices; the ticker above the wheel shows the one at the pointer.
  await expect(wheel.locator("text")).toHaveCount(0);
  await expect(box).toHaveText(/^Big\d+ P\.$/);
  expect(await atPointer(page)).toBe(await box.textContent());

  const winner = page.getByRole("button", { name: /^Big\d+ P\.$/ });
  const recorded = async () => {
    const draws = await drawsOn(wheelId as string);
    const u = users.find((x) => x.id === draws.at(-1)?.winner_user_id)!;
    return `${u.fullName.split(" ")[0]} P.`;
  };

  // Animated: the ticker runs through the names as the wheel turns, and both
  // stop on the winner the server drew.
  await page.getByRole("button", { name: "Spin", exact: true }).click();
  await expect(page.getByText("Spinning…")).toBeVisible();
  const passing = new Set<string>();
  for (let i = 0; i < 12; i++) {
    passing.add((await box.textContent()) ?? "");
    await page.waitForTimeout(100);
  }
  expect(passing.size, "the box changes as the wheel turns").toBeGreaterThan(3);
  await expect(winner).toBeVisible({ timeout: 15_000 });
  const name = await recorded();
  await expect(winner).toHaveText(name);
  await expect(box).toHaveText(name);
  expect(await atPointer(page)).toBe(name);
  await expect(page.getByTestId("entrant-count")).toHaveText("31");
  // The ticker is the winner (click: the full name); no separate card.
  await expect(page.getByRole("main").getByText("Winner", { exact: true })).toHaveCount(0);
  await winner.click();
  await expect(page.getByTestId("full-name")).toHaveText(users.find((u) => `${u.fullName.split(" ")[0]} P.` === name)!.fullName);

  // Reduced motion: the winner at once, in the box too (31 names: still the big wheel).
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "Spin again" }).click();
  await expect(winner).not.toHaveText(name, { timeout: 3_000 });
  await expect(page.getByText("Spinning…")).not.toBeVisible();
  const next = await recorded();
  await expect(winner).toHaveText(next);
  await expect(box).toHaveText(next);
  expect(await atPointer(page)).toBe(next);
});

test("reduced motion, over 30 entrants: the pointer is on the winner from the first frame they show", async ({ page }) => {
  const event = await createEvent({ title: "Calm Raffle Night" });
  const users = await Promise.all(Array.from({ length: 40 }, (_, i) => createUser({ fullName: `Calm${i} Person${i}` })));
  const { error } = await admin.from("attendance").insert(users.map((u) => ({ event_id: event.id, user_id: u.id })));
  expect(error).toBeNull();
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  const { data: wheelId } = await officer.rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Calm prize" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/raffle/${wheelId}`);

  // The first spin takes nobody off the wheel; every later one redraws all its slices.
  for (let spin = 0; spin < 6; spin++) {
    const button = page.getByRole("button", { name: spin ? "Spin again" : "Spin", exact: true });
    await expect(button).toBeEnabled();
    // Watched from inside the page, frame by frame, starting before the click.
    const frames = page.evaluate(async () => {
      const winner = () => document.querySelector('button [data-testid="wheel-name"]')?.textContent ?? null;
      const before = winner();
      const seen: { winner: string; atPointer: string | null; moving: number }[] = [];
      const end = performance.now() + 10_000;
      while (seen.length < 5 && performance.now() < end) {
        await new Promise(requestAnimationFrame);
        const name = winner();
        if (!name || (name === before && seen.length === 0)) continue;
        const wheel = document.querySelector('[data-testid="raffle-wheel"]')!;
        const r = wheel.getBoundingClientRect();
        const hit = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height * 0.1).find((el) => el.closest("[data-name]"));
        seen.push({
          winner: name,
          atPointer: hit?.closest("[data-name]")?.getAttribute("data-name") ?? null,
          moving: wheel.getAnimations({ subtree: true }).length,
        });
      }
      return seen;
    });
    await button.click();
    const seen = await frames;
    expect(seen).toHaveLength(5);
    const winner = seen[0].winner;
    expect(seen, `spin ${spin + 1}`).toEqual(seen.map(() => ({ winner, atPointer: winner, moving: 0 })));
    const draws = await drawsOn(wheelId as string);
    expect(draws).toHaveLength(spin + 1);
    const drawn = users.find((u) => u.id === draws.at(-1)!.winner_user_id)!;
    expect(winner).toBe(`${drawn.fullName.split(" ")[0]} P.`);
  }
});

test("who a wheel includes: three switches, off by default, only when it's made; shown to officers, never on the projector", async ({ page }) => {
  const event = await createEvent({ open: true, title: "Groups Night" });
  const mia = await createUser({ fullName: "Mia Member" });
  const cam = await createUser({ fullName: "Cam Committee" });
  const dee = await createUser({ fullName: "Dee Director", officer: true });
  const oz = await createUser({ fullName: "Oz Officer", officer: true });
  await admin.from("profiles").update({ club_title: "committee" }).eq("id", cam.id);
  await admin.from("profiles").update({ club_title: "director" }).eq("id", dee.id);
  for (const u of [mia, cam, dee, oz, await userByUniqname(SEEDED.owner)]) expect(await checkInAs(u, event.code)).toBe("ok");

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}?tab=raffle`);
  const raffle = page.getByRole("region", { name: "Raffle" });
  const switches = {
    committee: raffle.getByRole("switch", { name: "Include committee members" }),
    directors: raffle.getByRole("switch", { name: "Include directors" }),
    officers: raffle.getByRole("switch", { name: "Include officers" }),
  };
  const make = async (name: string, on: (keyof typeof switches)[]) => {
    for (const s of Object.values(switches)) await expect(s).not.toBeChecked();
    await raffle.getByLabel("Wheel name").fill(name);
    for (const s of on) await switches[s].check();
    await raffle.getByRole("button", { name: "Create wheel" }).click();
    const card = raffle.getByRole("article", { name, exact: true });
    await expect(card).toBeVisible();
    return card;
  };

  const plain = await make("Members", []);
  await expect(plain).toContainText("1 in the draw");
  await expect(plain).not.toContainText("Includes");
  for (const [name, on, label] of [
    ["With committee", ["committee"], "Includes committee members"],
    ["With directors", ["directors"], "Includes directors"],
    ["With officers", ["officers"], "Includes officers"],
  ] as const) {
    const card = await make(name, [...on]);
    await expect(card).toContainText("2 in the draw");
    await expect(card.getByText(label, { exact: true })).toBeVisible();
  }
  const all = await make("Everyone", ["committee", "directors", "officers"]);
  await expect(all).toContainText("4 in the draw"); // not the owner
  await expect(all.getByText("Includes committee members, directors and officers")).toBeVisible();
  await expect(all.getByRole("switch", { name: /^Include/ })).toHaveCount(0);

  // A wheel's name can change; who it includes can't.
  await all.getByRole("button", { name: /Rename/ }).click();
  await expect(all.getByRole("switch", { name: /^Include/ })).toHaveCount(0);

  await page.reload();
  await raffle.getByRole("link", { name: "Open wheel Everyone on the projector" }).click();
  await expect(page.getByTestId("entrant-count")).toHaveText("4");
  for (const name of ["Mia M.", "Cam C.", "Dee D.", "Oz O."]) await expect(page.getByTestId("raffle-wheel")).toContainText(name);
  expect(await page.getByRole("main").innerText()).not.toMatch(/includes|committee members|directors|officers/i);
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

test("Epic mode: off = the usual spin; on = the Epic show landing on the server's winner; remembered; locked mid-spin", async ({ page }) => {
  test.setTimeout(150_000);
  const event = await createEvent({ title: "Epic Raffle Night" });
  const users = await Promise.all(["Ann Epic", "Bo Epic", "Cy Epic", "Dee Epic", "Eve Epic", "Flo Epic"].map((fullName) => createUser({ fullName })));
  const { error } = await admin.from("attendance").insert(users.map((u) => ({ event_id: event.id, user_id: u.id })));
  expect(error).toBeNull();
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  const { data: wheelId } = await officer.rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Epic prize" });
  const recorded = async () => {
    const draws = await drawsOn(wheelId as string);
    const u = users.find((x) => x.id === draws.at(-1)?.winner_user_id)!;
    return { short: `${u.fullName.split(" ")[0]} ${u.fullName.split(" ")[1][0]}.`, full: u.fullName };
  };

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/raffle/${wheelId}`);
  const main = page.getByRole("main");
  const epic = main.getByRole("switch", { name: "Epic" });
  const sound = main.getByRole("button", { name: "Sound" });
  const winner = main.getByRole("button", { name: /^(Ann|Bo|Cy|Dee|Eve|Flo) E\.$/ });
  const show = page.getByTestId("epic-show");

  // Off by default: the usual spin, no Epic show. The switch is locked mid-spin.
  await expect(epic).toHaveAttribute("aria-checked", "false");
  await expect(sound).toHaveCount(0);
  await main.getByRole("button", { name: "Spin", exact: true }).click();
  await expect(main.getByText("Spinning…")).toBeVisible();
  await expect(epic).toBeDisabled();
  await expect(winner).toBeVisible({ timeout: 15_000 });
  await expect(winner).toHaveText((await recorded()).short);
  await expect(show).toHaveCount(0);
  await expect(page.getByTestId("epic-result")).toHaveCount(0);
  await expect(epic).toBeEnabled();

  // On, with the sound off by default. Both are remembered on this device.
  await epic.click();
  await expect(epic).toHaveAttribute("aria-checked", "true");
  await expect(sound).toHaveAttribute("aria-pressed", "false");
  await page.reload();
  await expect(epic).toHaveAttribute("aria-checked", "true");
  await expect(sound).toHaveAttribute("aria-pressed", "false");
  await sound.click();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  await sound.click();
  await expect(sound).toHaveAttribute("aria-pressed", "false");

  // The Epic spin: lights down and 3 · 2 · 1, the spin, then the reveal on the
  // name the server drew. Locked the whole time.
  await main.getByRole("button", { name: "Spin", exact: true }).click();
  await expect(page.getByTestId("epic-count")).toHaveText("3");
  await expect(epic).toBeDisabled();
  await expect(page.getByTestId("epic-count")).toHaveText("1");
  await expect(show).toHaveAttribute("data-step", "spin");
  await expect(epic).toBeDisabled();
  await expect(show).toHaveAttribute("data-step", "reveal", { timeout: 15_000 });
  const first = await recorded();
  await expect(page.getByTestId("epic-winner")).toHaveText(first.short);
  await expect(page.getByTestId("epic-flash")).toHaveCount(1);
  await expect(epic).toBeDisabled();
  // Then it settles: the usual winner card (gold), every button free to use.
  await expect(show).toHaveAttribute("data-step", "settled", { timeout: 10_000 });
  await expect(page.getByTestId("epic-reveal")).toHaveCount(0);
  await expect(page.getByTestId("epic-result")).toBeVisible();
  await expect(winner).toHaveText(first.short);
  await expect(epic).toBeEnabled();
  // The wheel stopped on the winner (the pointer is at the top).
  const top = await page.getByTestId("raffle-wheel").evaluate((svg) => {
    const r = svg.getBoundingClientRect();
    const hit = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height * 0.1);
    return hit.find((el) => el.closest("[data-epic-spin] > g"))?.closest("[data-epic-spin] > g")?.textContent ?? null;
  });
  expect(top).toBe(first.short);

  // The full name, as always.
  await winner.click();
  await expect(page.getByTestId("full-name")).toHaveText(first.full);

  // Reduced motion: a calm countdown and a fade-in reveal. No flash, and
  // "Not here" works the same: skipped, someone else drawn.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await main.getByRole("button", { name: "Not here? Draw again" }).click();
  await expect(page.getByTestId("epic-count")).toHaveText("3");
  await expect(show).toHaveAttribute("data-step", "reveal", { timeout: 10_000 });
  const second = await recorded();
  expect(second.short).not.toBe(first.short);
  await expect(page.getByTestId("epic-winner")).toHaveText(second.short);
  await expect(page.getByTestId("epic-flash")).toHaveCount(0);
  await expect(show).toHaveAttribute("data-step", "settled", { timeout: 10_000 });
  await expect(winner).toHaveText(second.short);
  expect((await drawsOn(wheelId as string)).map((d) => d.status)).toEqual(["won", "skipped", "won"]);

  // Off again: back to the usual spin.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await epic.click();
  await expect(epic).toHaveAttribute("aria-checked", "false");
  await expect(sound).toHaveCount(0);
  await main.getByRole("button", { name: "Spin again" }).click();
  await expect(main.getByText("Spinning…")).toBeVisible();
  await expect(page.getByTestId("epic-count")).toHaveCount(0);
  await expect(winner).toHaveText((await recorded()).short, { timeout: 15_000 });
  await expect(page.getByTestId("epic-result")).toHaveCount(0);

  // Exit works mid-show too.
  await epic.click();
  await main.getByRole("button", { name: "Spin again" }).click();
  await expect(page.getByTestId("epic-count")).toBeVisible();
  await main.getByRole("link", { name: "Exit" }).click();
  await expect(page).toHaveURL(new RegExp(`/officer/events/${event.id}\\?tab=raffle$`));
  await expect(page.getByRole("region", { name: "Raffle" })).toBeVisible();
  await expect(page.getByTestId("epic-count")).toBeHidden();
  // Back: the show skipped to the end (nothing stuck mid-countdown), and the
  // winner the server drew is on screen.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/raffle/${wheelId}$`));
  await expect(winner).toHaveText((await recorded()).short);
  await expect(page.getByTestId("epic-count")).toHaveCount(0);
  await expect(page.getByTestId("epic-reveal")).toHaveCount(0);
  await expect(epic).toBeEnabled();
});

test("Epic mode with over 30 entrants: the name ticker follows the wheel and both stop on the server's winner", async ({ page }) => {
  test.setTimeout(90_000);
  const event = await createEvent({ title: "Big Epic Night" });
  const users = await Promise.all(Array.from({ length: 31 }, (_, i) => createUser({ fullName: `Big${i} Epic${i}` })));
  const { error } = await admin.from("attendance").insert(users.map((u) => ({ event_id: event.id, user_id: u.id })));
  expect(error).toBeNull();
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  const { data: wheelId } = await officer.rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Big epic prize" });

  await signIn(page, SEEDED.officer, `/officer/events/${event.id}/raffle/${wheelId}`);
  const box = page.getByTestId("wheel-name");
  const show = page.getByTestId("epic-show");
  await page.getByRole("switch", { name: "Epic" }).click();
  await page.getByRole("button", { name: "Spin", exact: true }).click();
  await expect(show).toHaveAttribute("data-step", "spin", { timeout: 10_000 });
  const passing = new Set<string>();
  for (let i = 0; i < 12; i++) {
    passing.add((await box.textContent()) ?? "");
    await page.waitForTimeout(100);
  }
  expect(passing.size, "the box changes as the wheel turns").toBeGreaterThan(3);
  await expect(show).toHaveAttribute("data-step", "reveal", { timeout: 20_000 });
  const draws = await drawsOn(wheelId as string);
  const u = users.find((x) => x.id === draws.at(-1)?.winner_user_id)!;
  const name = `${u.fullName.split(" ")[0]} E.`;
  await expect(page.getByTestId("epic-winner")).toHaveText(name);
  await expect(box).toHaveText(name);
  await expect(show).toHaveAttribute("data-step", "settled", { timeout: 10_000 });
  await expect(page.getByRole("button", { name: /^Big\d+ E\.$/ })).toHaveText(name);
  await expect(box).toHaveText(name);
  expect(await atPointer(page)).toBe(name);
});

/** The next spin reaches the server, but its reply never comes back. */
async function loseNextReply(page: Page) {
  let lost = false;
  await page.route("**/raffle/**", async (r) => {
    if (lost || !r.request().headers()["next-action"]) return r.fallback();
    lost = true;
    await r.fetch();
    await r.abort("connectionreset");
  });
}

test("a winner whose reply got lost is shown before anyone else is drawn, also after reopening the wheel", async ({ page, pageErrors }, testInfo) => {
  const event = await createEvent({ open: true, title: "Lost Reply Night" });
  const people = await Promise.all(["Ada", "Ben", "Cleo"].map((n) => createUser({ fullName: `${n} Lost` })));
  for (const u of people) expect(await checkInAs(u, event.code)).toBe("ok");
  const short = (id: string) => `${people.find((p) => p.id === id)!.fullName.split(" ")[0]} L.`;
  const officer = await clientAs(await userByUniqname(SEEDED.officer));
  const { data: wheelId } = await officer.rpc("create_raffle_wheel", { p_event_id: event.id, p_name: "Headset" });
  const url = `/officer/events/${event.id}/raffle/${wheelId}`;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, SEEDED.officer, url);
  const winner = page.getByRole("button", { name: /^(Ada|Ben|Cleo) L\.$/ });
  const alert = page.getByRole("main").getByRole("alert");

  // Lost on the first spin: the next one shows that winner, and draws nobody new.
  await loseNextReply(page);
  await page.getByRole("button", { name: "Spin", exact: true }).click();
  await expect(alert).toHaveText("Connection lost. Try again: if a winner was already picked, you'll see them now.");
  await expect.poll(async () => (await drawsOn(wheelId)).length).toBe(1);
  const [first] = await drawsOn(wheelId);
  await page.getByRole("button", { name: /^(Spin|Show winner)$/ }).click();
  await expect(winner).toHaveText(short(first.winner_user_id));
  expect(await drawsOn(wheelId)).toHaveLength(1);

  // "Not here?" lost after it went through: trying again shows the replacement it drew.
  await page.unrouteAll({ behavior: "wait" });
  await loseNextReply(page);
  await page.getByRole("button", { name: "Not here? Draw again" }).click();
  await expect(alert).toContainText("Connection lost.");
  await page.getByRole("button", { name: "Not here? Draw again" }).click();
  await expect(winner).not.toHaveText(short(first.winner_user_id));
  let draws = await drawsOn(wheelId);
  expect(draws.map((d) => d.status)).toEqual(["skipped", "won"]);
  await expect(winner).toHaveText(short(draws[1].winner_user_id));

  // Lost, and the officer leaves: the event page says so, and the wheel shows them when it's opened again,
  // even with nobody left in the draw.
  await page.unrouteAll({ behavior: "wait" });
  await loseNextReply(page);
  await page.getByRole("button", { name: "Spin again" }).click();
  await expect(alert).toContainText("Connection lost.");
  await page.goto(`/officer/events/${event.id}?tab=raffle`);
  const notShown = page.getByText("Not shown yet: open the wheel");
  await expect(notShown).toBeVisible();
  await notShown.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("raffle-not-shown-list.png") });
  await page.goto(url);
  await expect(page.getByTestId("entrant-count")).toHaveText("0");
  await expect(alert).toHaveText("A winner was picked but never shown. Show them before the next spin.");
  await page.screenshot({ path: testInfo.outputPath("raffle-show-winner.png") });
  await page.getByRole("button", { name: "Show winner" }).click();
  draws = await drawsOn(wheelId);
  expect(draws.map((d) => d.status)).toEqual(["skipped", "won", "won"]);
  await expect(winner).toHaveText(short(draws[2].winner_user_id));
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Spin again" })).toBeDisabled();
  await page.goto(`/officer/events/${event.id}?tab=raffle`);
  await expect(page.getByRole("table", { name: "Draws on the Headset wheel" })).toBeVisible();
  await expect(page.getByText("Not shown yet: open the wheel")).toHaveCount(0);

  const rest = pageErrors.filter((e) => !/ERR_CONNECTION_RESET/.test(e));
  pageErrors.splice(0, pageErrors.length, ...rest);
});
