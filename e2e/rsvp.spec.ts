// 4. RSVP: toggle on/off; counts only in officer views; the CSV lists RSVP'd no-shows.
import { checkInAs, clientAs, createEvent, createUser, rsvpAs } from "./support/db";
import { SEEDED } from "./support/db";
import { expect, signIn, test } from "./support/fixtures";

test("a member RSVPs and un-RSVPs; it sticks across reloads", async ({ page }) => {
  const event = await createEvent({ startMin: 60 * 24 * 3, endMin: 60 * 24 * 3 + 120 });
  await page.goto(`/events/${event.id}`);
  await expect(page.getByRole("link", { name: "RSVP with umich" })).toBeVisible();

  const member = await createUser();
  await signIn(page, member, `/events/${event.id}`);
  // "I'm going", then "You're going" once RSVP'd.
  const toggle = page.getByRole("button", { name: /I.m going|You.re going/ });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
});

test("signing in to RSVP saves the RSVP, once: for a member, and for a first-timer through /welcome", async ({ page }) => {
  const event = await createEvent({ startMin: 60 * 24 * 3, endMin: 60 * 24 * 3 + 120 });
  await page.goto(`/events/${event.id}`);
  const href = (await page.getByRole("link", { name: "RSVP with umich" }).getAttribute("href"))!;
  const next = new URL(href, page.url()).searchParams.get("next")!; // where sign-in sends them back to
  const toggle = page.getByRole("button", { name: /I.m going|You.re going/ });

  await signIn(page, await createUser(), next);
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(new RegExp(`/events/${event.id}$`)); // the address is clean again
  // Changing their mind sticks: a reload doesn't RSVP again.
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");

  await signIn(page, await createUser({ onboarded: false, fullName: "Fia First" }), next);
  await expect(page).toHaveURL(/\/welcome\?next=/);
  await page.getByRole("button", { name: "Let's go" }).click();
  await expect(page).toHaveURL(new RegExp(`/events/${event.id}$`));
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
});

test("RSVP counts show only to officers; the CSV includes RSVP'd no-shows", async ({ page, browser }) => {
  const event = await createEvent({ open: true, capacity: 20 });
  const came = await createUser({ fullName: "Cara Came" });
  const noShow = await createUser({ fullName: "Ned Noshow" });
  await rsvpAs(came, event.id);
  await rsvpAs(noShow, event.id);
  expect(await checkInAs(came, event.code)).toBe("ok");

  // Public views: no RSVP numbers, no names.
  for (const path of [`/events/${event.id}`, "/events", "/"]) {
    await page.goto(path);
    const text = await page.locator("main").innerText();
    expect(text, path).not.toMatch(/going \(RSVP\)|\bRSVPs?\b\s*\d|Ned Noshow/);
  }

  const officer = await browser.newPage();
  await signIn(officer, SEEDED.officer, "/officer/events");
  const card = officer.locator("article, li").filter({ has: officer.getByText(event.title, { exact: true }) }).last();
  await expect(card).toContainText(/2\s*\/\s*20\s*going/);
  await officer.goto(`/officer/events/${event.id}?tab=attendance`);
  await expect(officer.getByRole("heading", { name: /RSVPs/ })).toContainText("2");

  const res = await officer.request.get(`/officer/events/${event.id}/attendance.csv`);
  expect(res.status()).toBe(200);
  const rows = (await res.text()).replace(/^﻿/, "").trim().split(/\r?\n/);
  expect(rows[0]).toContain("RSVP");
  const line = (name: string) => rows.find((r) => r.includes(name)) ?? "";
  const cells = (r: string) => [...r.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1]);
  // Columns: ..., Checked in, Checked in at, Manual, RSVP
  expect(cells(line("Cara Came")).slice(-4)).toEqual(["Yes", expect.any(String), "No", "Yes"]);
  expect(cells(line("Ned Noshow")).slice(-4)).toEqual(["No", "", "", "Yes"]); // RSVP'd, didn't come
  await officer.close();

  // Members can't download it.
  await signIn(page, came, "/");
  const denied = await page.request.get(`/officer/events/${event.id}/attendance.csv`);
  expect(denied.status()).toBeGreaterThanOrEqual(400);
});

test("too many RSVP changes are refused with a clear message; other members aren't affected", async ({ page, pageErrors }) => {
  const event = await createEvent({ startMin: 60 * 24 * 3, endMin: 60 * 24 * 3 + 120 });
  const member = await createUser();
  const asMember = await clientAs(member);
  // 20 changes straight at the API (10 on, 10 off), like a script would.
  for (let i = 0; i < 10; i++) {
    expect((await asMember.from("event_rsvps").insert({ event_id: event.id, user_id: member.id })).error).toBeNull();
    expect((await asMember.from("event_rsvps").delete().eq("event_id", event.id).eq("user_id", member.id)).error).toBeNull();
  }
  await signIn(page, member, `/events/${event.id}`);
  const toggle = page.getByRole("button", { name: /I.m going|You.re going/ });
  await toggle.click();
  await expect(page.getByText("Too many changes. Try again in a few minutes.")).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  // The refused request is a 400, which the browser logs.
  expect(pageErrors.length).toBeGreaterThan(0);
  expect(pageErrors.every((e) => /status of 400/.test(e))).toBe(true);
  pageErrors.length = 0;

  await rsvpAs(await createUser(), event.id);
});
