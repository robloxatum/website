import "server-only";
import { generateRequestDetails } from "web-push";
import { e2eEnabled } from "@/lib/e2e";
import { siteUrl } from "@/lib/metadata";
import { createAdminClient } from "@/lib/supabase/admin";
import { CLUB_TIME_ZONE, formatTime } from "@/lib/time";
import { teamLabel } from "@/lib/teams";
import { dueForReminder, gameLinkMessage, isPushEndpoint, parseClaimed, raffleWinMessage, reminderMessage, rollCallMessage, rsvpsToRemind, teamMessage, type PushMessage } from "./subscription";

// Sending push notifications (Web Push with VAPID). Needs, on the server:
//   NEXT_PUBLIC_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY   (npx web-push generate-vapid-keys)
//   SUPABASE_SECRET_KEY                               (to read other members' devices)
//   VAPID_SUBJECT (optional)                          mailto: or https: contact; defaults to the site URL
// Without them, nothing is sent and the settings card stays hidden.

type Row = { id: string; user_id: string; endpoint: string; p256dh: string; auth: string };
const COLUMNS = "id, user_id, endpoint, p256dh, auth";

function vapid() {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return null;
  const subject = process.env.VAPID_SUBJECT || siteUrl();
  return { publicKey, privateKey, subject };
}

export function pushConfigured(): boolean {
  return Boolean(vapid() && process.env.SUPABASE_SECRET_KEY);
}

export type SendResult = { sent: number; removed: number; failed: number };

/**
 * Sends one message to each device. Devices the push service says are gone
 * (404/410: notifications turned off, app removed) are deleted.
 */
async function sendToDevices(rows: Row[], message: PushMessage, opts: { ttl: number; urgency: "normal" | "high" }): Promise<SendResult> {
  const vapidDetails = vapid();
  const db = createAdminClient();
  const result: SendResult = { sent: 0, removed: 0, failed: 0 };
  if (!vapidDetails || !db || rows.length === 0) return result;
  const payload = JSON.stringify(message);
  const mock = e2eEnabled() ? process.env["E2E_PUSH_SERVICE"] : undefined;
  const gone: string[] = [];

  const one = async (row: Row) => {
    if (!isPushEndpoint(row.endpoint)) {
      gone.push(row.id);
      return;
    }
    try {
      const req = generateRequestDetails({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, payload, {
        vapidDetails,
        TTL: opts.ttl,
        urgency: opts.urgency,
        topic: message.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32),
      });
      // E2E builds only: the local mock push service gets it instead, by path.
      const target = mock ? `${mock}${new URL(req.endpoint).pathname}` : req.endpoint;
      const res = await fetch(target, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        body: req.body ? new Uint8Array(req.body) : undefined,
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404 || res.status === 410) gone.push(row.id);
      else if (res.ok) result.sent++;
      else {
        result.failed++;
        console.error("Push refused", res.status, new URL(row.endpoint).host);
      }
    } catch (e) {
      result.failed++;
      console.error("Push failed", e instanceof Error ? e.message : e);
    }
  };

  // A few at a time.
  const queue = [...rows];
  await Promise.all(Array.from({ length: Math.min(8, queue.length) }, async () => {
    for (let row = queue.shift(); row; row = queue.shift()) await one(row);
  }));

  if (gone.length) {
    const { error } = await db.from("push_subscriptions").delete().in("id", gone);
    if (error) console.error("Couldn't remove expired push devices", error.message);
    else result.removed = gone.length;
  }
  return result;
}

/**
 * "The game link is live": to members checked in to the event who turned that
 * on, except the officer who posted it. Only while the event is live (members
 * can't open the link otherwise).
 */
export async function notifyGameLinkLive(eventId: string, label: string | null, replaced: boolean, postedBy: string): Promise<SendResult> {
  const db = createAdminClient();
  if (!db || !vapid()) return { sent: 0, removed: 0, failed: 0 };
  const { data: event } = await db.from("events").select("id, title, starts_at, ends_at").eq("id", eventId).eq("state", "active").maybeSingle();
  const now = Date.now();
  if (!event || new Date(event.starts_at).getTime() > now || new Date(event.ends_at).getTime() <= now) {
    return { sent: 0, removed: 0, failed: 0 };
  }
  const { data: attendees } = await db.from("attendance").select("user_id").eq("event_id", eventId);
  const ids = (attendees ?? []).map((a) => a.user_id as string).filter((id) => id !== postedBy);
  if (!ids.length) return { sent: 0, removed: 0, failed: 0 };
  const { data: rows, error } = await db.from("push_subscriptions").select(COLUMNS).eq("game_links", true).in("user_id", ids);
  if (error) {
    console.error("Couldn't read push devices", error.message);
    return { sent: 0, removed: 0, failed: 0 };
  }
  return sendToDevices((rows ?? []) as Row[], gameLinkMessage(event, label, replaced), { ttl: 60 * 60, urgency: "high" });
}

/**
 * "Still here?" to members checked in who aren't marked as left, except the
 * officer who asked, on devices with game link notifications on. Useless once
 * the roll call is over, so it isn't delivered after that.
 */
export async function notifyRollCall(eventId: string, minutes: number, startedBy: string): Promise<SendResult> {
  const none: SendResult = { sent: 0, removed: 0, failed: 0 };
  const db = createAdminClient();
  if (!db || !vapid()) return none;
  const [{ data: event }, { data: attendees }, { data: left }] = await Promise.all([
    db.from("events").select("id, title").eq("id", eventId).maybeSingle(),
    db.from("attendance").select("user_id").eq("event_id", eventId),
    db.from("event_presence").select("user_id").eq("event_id", eventId).eq("status", "left"),
  ]);
  if (!event) return none;
  const skip = new Set([startedBy, ...(left ?? []).map((l) => l.user_id as string)]);
  const ids = (attendees ?? []).map((a) => a.user_id as string).filter((id) => !skip.has(id));
  if (!ids.length) return none;
  const { data: rows, error } = await db.from("push_subscriptions").select(COLUMNS).eq("game_links", true).in("user_id", ids);
  if (error) {
    console.error("Couldn't read push devices", error.message);
    return none;
  }
  return sendToDevices((rows ?? []) as Row[], rollCallMessage(event), { ttl: minutes * 60, urgency: "high" });
}

/**
 * "You're on Team Red. Open the site to join your server." to members just put
 * on a team (random assignment, newcomers, a move), on devices with game link
 * notifications on. Only while the event is live, like the link itself. Reads
 * each member's CURRENT team, so a quick second change never sends a stale one.
 * The message never contains the link.
 */
export async function notifyTeams(eventId: string, userIds: string[]): Promise<SendResult> {
  const total: SendResult = { sent: 0, removed: 0, failed: 0 };
  const db = createAdminClient();
  if (!db || !vapid() || !userIds.length) return total;
  const { data: event } = await db.from("events").select("id, title, starts_at, ends_at").eq("id", eventId).eq("state", "active").maybeSingle();
  const now = Date.now();
  if (!event || new Date(event.starts_at).getTime() > now || new Date(event.ends_at).getTime() <= now) return total;
  const { data: placed, error } = await db
    .from("event_team_members")
    .select("user_id, event_teams(name)")
    .eq("event_id", eventId)
    .in("user_id", [...new Set(userIds)])
    .returns<{ user_id: string; event_teams: { name: string } | null }[]>();
  if (error) {
    console.error("Couldn't read teams", error.message);
    return total;
  }
  const teamOf = new Map((placed ?? []).filter((p) => p.event_teams).map((p) => [p.user_id, p.event_teams!.name]));
  if (!teamOf.size) return total;
  const { data: rows, error: devicesError } = await db
    .from("push_subscriptions")
    .select(COLUMNS)
    .eq("game_links", true)
    .in("user_id", [...teamOf.keys()]);
  if (devicesError) {
    console.error("Couldn't read push devices", devicesError.message);
    return total;
  }
  // One send per team (same message for everyone on it).
  const byTeam = new Map<string, Row[]>();
  for (const row of (rows ?? []) as Row[]) {
    const team = teamOf.get(row.user_id);
    if (team) byTeam.set(team, [...(byTeam.get(team) ?? []), row]);
  }
  for (const [team, devices] of byTeam) {
    const r = await sendToDevices(devices, teamMessage(event, teamLabel(team)), { ttl: 60 * 60, urgency: "high" });
    total.sent += r.sent;
    total.removed += r.removed;
    total.failed += r.failed;
  }
  return total;
}

export type RaffleWin = {
  id: string;
  winner_user_id: string;
  raffle_wheels: { name: string; events: { id: string; title: string } | null } | null;
};

/**
 * The wheel's wins whose "You won" hasn't gone out, still "won": claimed
 * (notified_at set) so each push is sent once, even if two calls overlap, and
 * the winner's phone shows its "You won!" card, with or without push set up. Called
 * when the next draw happens on the wheel (before drawing, so the new winner
 * isn't included) and when the officer closes the raffle view. A draw marked
 * "not here" is skipped first, so it's never claimed. Nor is a winner the
 * projector hasn't shown yet. Send the result with
 * sendRaffleWins, after the response: nothing waits on a timer.
 */
export async function claimRaffleWins(wheelId: string): Promise<RaffleWin[]> {
  const db = createAdminClient();
  if (!db) return [];
  const { data, error } = await db
    .from("raffle_draws")
    .update({ notified_at: new Date().toISOString() })
    .eq("wheel_id", wheelId)
    .eq("status", "won")
    .is("notified_at", null)
    .not("shown_at", "is", null)
    .select("id, winner_user_id, raffle_wheels(name, events(id, title))")
    .returns<RaffleWin[]>();
  if (error) {
    console.error("Couldn't claim raffle wins", error.message);
    return [];
  }
  return data ?? [];
}

/**
 * Wins nobody has announced that are due by themselves: 2 minutes after the
 * wheel stopped, or when the event ended (private.raffle_win_due_at() in the
 * database decides). Claimed and sent, each once.
 */
export async function sendDueRaffleWins(): Promise<void> {
  const db = createAdminClient();
  if (!db) return;
  const { data: ids, error } = await db.rpc("claim_due_raffle_wins").returns<string[]>();
  if (error) return console.error("Couldn't claim due raffle wins", error.message);
  if (!Array.isArray(ids) || !ids.length) return;
  const { data: wins, error: readError } = await db
    .from("raffle_draws")
    .select("id, winner_user_id, raffle_wheels(name, events(id, title))")
    .in("id", ids)
    .returns<RaffleWin[]>();
  if (readError) return console.error("Couldn't read due raffle wins", readError.message);
  await sendRaffleWins(wins ?? []);
}

/** Well inside the 5 minutes a request may run on the host. */
const WATCH_MS = 220_000;
const LOOK_MS = 15_000;

/**
 * After a spin, once the response is sent: waits until the win is due and
 * announces it, whatever happens to the officers' screens. Stops as soon as
 * it's announced another way or "Not here?" takes it back.
 */
export async function announceAfterSpin(drawId: string): Promise<void> {
  const db = createAdminClient();
  if (!db) return;
  const until = Date.now() + WATCH_MS;
  while (Date.now() < until) {
    const { data: left, error } = await db.rpc("raffle_win_due_in", { p_draw_id: drawId });
    if (!error && typeof left !== "number") return;
    if (!error && left <= 0) return sendDueRaffleWins();
    // Looked at again now and then: it depends on when the wheel stopped, and when the event ends.
    await new Promise((r) => setTimeout(r, error ? LOOK_MS : Math.min(left * 1000 + 500, LOOK_MS)));
  }
}

/** "You won <wheel> at <event>!" to each winner's devices. */
export async function sendRaffleWins(wins: RaffleWin[]): Promise<SendResult> {
  const total = { sent: 0, removed: 0, failed: 0 };
  const db = createAdminClient();
  if (!db || !wins.length) return total;
  const { data: rows, error } = await db
    .from("push_subscriptions")
    .select(COLUMNS)
    .in("user_id", [...new Set(wins.map((w) => w.winner_user_id))]);
  if (error) {
    console.error("Couldn't read push devices", error.message);
    return total;
  }
  for (const win of wins) {
    const wheel = win.raffle_wheels;
    if (!wheel?.events) continue;
    const devices = ((rows ?? []) as Row[]).filter((r) => r.user_id === win.winner_user_id);
    const r = await sendToDevices(devices, raffleWinMessage(wheel.events, wheel.name, win.id), { ttl: 60 * 60, urgency: "high" });
    total.sent += r.sent;
    total.removed += r.removed;
    total.failed += r.failed;
  }
  return total;
}

const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: CLUB_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const dayWord = (startsAt: string, now: Date) => (dayFmt.format(now) === dayFmt.format(new Date(startsAt)) ? "Today" : "Tomorrow");

/**
 * Daily (cron): a reminder for each event starting in the next 24 hours, to
 * everyone who turned reminders on and hasn't RSVP'd (they get the ones from
 * sendRsvpReminders instead). Each event is reminded once, ever.
 */
export async function sendDueReminders(now = new Date()): Promise<{ events: number } & SendResult> {
  const total = { events: 0, sent: 0, removed: 0, failed: 0 };
  const db = createAdminClient();
  if (!db || !vapid()) return total;
  const until = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
  const { data: events, error } = await db
    .from("events")
    .select("id, title, location, starts_at")
    .eq("state", "active") // not cancelled or archived
    .gt("starts_at", now.toISOString())
    .lte("starts_at", until)
    .order("starts_at");
  if (error) throw new Error(`Couldn't read events: ${error.message}`);
  if (!events?.length) return total;
  const { data: sent } = await db.from("event_reminders_sent").select("event_id").in("event_id", events.map((e) => e.id));
  const due = dueForReminder(events, now, new Set((sent ?? []).map((s) => s.event_id as string)));
  if (!due.length) return total;

  const { data: rows, error: devicesError } = await db.from("push_subscriptions").select(COLUMNS).eq("event_reminders", true);
  if (devicesError) throw new Error(`Couldn't read push devices: ${devicesError.message}`);

  const { data: rsvps, error: rsvpsError } = await db.from("event_rsvps").select("event_id, user_id").in("event_id", due.map((e) => e.id));
  if (rsvpsError) throw new Error(`Couldn't read RSVPs: ${rsvpsError.message}`);

  for (const event of due) {
    // Claim it first: if two runs overlap, only one sends.
    const { error: claimError } = await db.from("event_reminders_sent").insert({ event_id: event.id });
    if (claimError) continue;
    const going = new Set((rsvps ?? []).filter((r) => r.event_id === event.id).map((r) => r.user_id as string));
    const devices = ((rows ?? []) as Row[]).filter((d) => !going.has(d.user_id));
    const r = await sendToDevices(devices, reminderMessage(event, dayWord(event.starts_at, now), formatTime(event.starts_at)), {
      ttl: 6 * 60 * 60,
      urgency: "normal",
    });
    total.events++;
    total.sent += r.sent;
    total.removed += r.removed;
    total.failed += r.failed;
  }
  return total;
}

/**
 * The day before and an hour before, to people who RSVP'd and have reminders on.
 * The database calls the site when one is due (every 5 minutes it looks), with a
 * code that works once. Null, and nothing sent, unless claim_rsvp_reminders()
 * accepts that code; it also marks them as sent, so each goes out once.
 */
export async function sendRsvpReminders(code: string, now = new Date()): Promise<({ events: number } & SendResult) | null> {
  const db = createAdminClient();
  if (!db || !vapid()) return null;
  const { data: result, error } = await db.rpc("claim_rsvp_reminders", { p_code: code });
  if (error) throw new Error(`Couldn't claim RSVP reminders: ${error.message}`);
  if (result === null) return null;
  const claimed = parseClaimed(result);
  if (!claimed) throw new Error("claim_rsvp_reminders gave an unexpected answer");

  const total = { events: 0, sent: 0, removed: 0, failed: 0 };
  if (!claimed.length) return total;
  const ids = claimed.map((c) => c.event_id);
  const [events, rsvps, daily, devices] = await Promise.all([
    db.from("events").select("id, title, location, starts_at").in("id", ids).eq("state", "active").gt("starts_at", now.toISOString()),
    db.from("event_rsvps").select("event_id, user_id, created_at").in("event_id", ids),
    db.from("event_reminders_sent").select("event_id, sent_at").in("event_id", ids),
    db.from("push_subscriptions").select(COLUMNS).eq("event_reminders", true),
  ]);
  for (const { error } of [events, rsvps, daily, devices]) if (error) throw new Error(`Couldn't read who to remind: ${error.message}`);

  for (const { event_id, kind } of claimed) {
    const event = events.data?.find((e) => e.id === event_id);
    if (!event) continue;
    const who = rsvpsToRemind((rsvps.data ?? []).filter((r) => r.event_id === event_id), kind, daily.data?.find((d) => d.event_id === event_id)?.sent_at);
    const rows = ((devices.data ?? []) as Row[]).filter((d) => who.has(d.user_id));
    const untilStart = Math.ceil((new Date(event.starts_at).getTime() - now.getTime()) / 1000);
    const r = await sendToDevices(rows, reminderMessage(event, kind === "hour" ? "Starting soon" : dayWord(event.starts_at, now), formatTime(event.starts_at)), {
      ttl: Math.min(untilStart, 6 * 60 * 60),
      urgency: kind === "hour" ? "high" : "normal",
    });
    total.events++;
    total.sent += r.sent;
    total.removed += r.removed;
    total.failed += r.failed;
  }
  return total;
}
