"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { getProfile } from "@/lib/auth";
import { isUuid } from "@/lib/events";
import { cleanPairingCode, isProjectorView, parseProjectorStatus, spinIsOver, TIMER_ACTIONS, TIMER_MAX, TIMER_MIN, type ProjectorStatus, type ProjectorView, type TimerAction } from "@/lib/projector";
import { announceAfterSpin, claimRaffleWins, sendDueRaffleWins, sendRaffleWins } from "@/lib/push/send";
import { createClient } from "@/lib/supabase/server";

// The projector. The SQL functions are the gate (officers only); these give
// friendly errors and send winners their "You won" once a wheel leaves the screen.
type Result = Promise<{ error?: string }>;

async function officerClient() {
  const profile = await getProfile();
  if (!profile) redirect("/login?next=/officer");
  if (!profile.is_officer) throw new Error("Officers only");
  return createClient();
}

/** The database's own messages for these are written for people. */
function say(error: { code?: string; message?: string }, fallback: string) {
  return error.message && (error.code === "P0001" || error.code === "P0002") ? `${error.message}.` : fallback;
}

/** Wins on this wheel that the room has seen, and still stand, get their push (after the response). */
async function notifyWinners(wheelId: string) {
  const wins = await claimRaffleWins(wheelId);
  if (wins.length) after(() => sendRaffleWins(wins).catch((e) => console.error("Raffle push failed", e)));
}

type ProjectorNow = NonNullable<ProjectorStatus["projector"]>;
type Client = Awaited<ReturnType<typeof createClient>>;

/** What's on now, by the database's clock. */
async function projectorNow(supabase: Client, eventId: string) {
  const { data, error } = await supabase.rpc("projector_status", { p_event_id: eventId });
  return error ? null : parseProjectorStatus(data).projector;
}

/**
 * The wheel on screen has stopped, so its winner has been shown. Officers'
 * screens say so too, but the one that spun may be locked or closed by now, and
 * a paired screen can't: without this, the next spin would be the same winner.
 */
async function settleSpin(supabase: Client, now: ProjectorNow | null): Promise<"spinning" | "failed" | null> {
  if (now?.view !== "raffle" || !now.draw_id || now.spin_age_ms === null) return null;
  if (!spinIsOver({ epic: !!now.spin_epic, age_ms: now.spin_age_ms })) return "spinning";
  const { error } = await supabase.rpc("mark_raffle_draw_shown", { p_draw_id: now.draw_id });
  return error ? "failed" : null;
}

export async function showOnProjector(
  eventId: string,
  view: ProjectorView,
  itemId: string | null = null,
  options: { results?: boolean; cloud?: boolean; epic?: boolean } = {},
): Result {
  const supabase = await officerClient();
  if (!isUuid(eventId) || !isProjectorView(view) || (itemId !== null && !isUuid(itemId))) return { error: "Unknown view." };
  const before = await projectorNow(supabase, eventId);
  const { error } = await supabase.rpc("set_projector", {
    p_event_id: eventId,
    p_view: view,
    p_item_id: itemId,
    p_show_results: options.results === true,
    p_word_cloud: options.cloud === true,
    p_epic: options.epic === true,
  });
  if (error) return { error: say(error, "Couldn't change the projector. Please try again.") };
  // A wheel has just left the screen: its winners hear about it, like when its own page is closed.
  if (before?.view === "raffle" && before.item_id && before.item_id !== itemId) {
    await settleSpin(supabase, before);
    await notifyWinners(before.item_id);
    refresh();
  }
  return {};
}

export async function hideProjectorCount(eventId: string, hide: boolean): Result {
  const supabase = await officerClient();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  const { error } = await supabase.rpc("set_projector_count", { p_event_id: eventId, p_hide: hide === true });
  return error ? { error: say(error, "Couldn't change the projector. Please try again.") } : {};
}

/** Runs the countdown on the projector. `seconds`: only to start it. */
export async function controlTimer(eventId: string, action: TimerAction, seconds: number | null = null): Result {
  const supabase = await officerClient();
  if (!isUuid(eventId) || !TIMER_ACTIONS.includes(action)) return { error: "Unknown timer." };
  if (action === "start" && !(Number.isInteger(seconds) && seconds! >= TIMER_MIN && seconds! <= TIMER_MAX)) return { error: "Pick a time from 5 seconds to 3 hours." };
  const { error } = await supabase.rpc("control_projector_timer", { p_event_id: eventId, p_action: action, p_seconds: action === "start" ? seconds : null });
  return error ? { error: say(error, "Couldn't change the timer. Please try again.") } : {};
}

/** Spin the wheel on the projector. `skipDrawId`: a winner who isn't here, so off the wheel first. */
export async function spinOnProjector(eventId: string, wheelId: string, skipDrawId: string | null = null): Result {
  const supabase = await officerClient();
  if (!isUuid(eventId) || !isUuid(wheelId) || (skipDrawId !== null && !isUuid(skipDrawId))) return { error: "Unknown wheel." };
  if (skipDrawId) {
    const { error } = await supabase.rpc("skip_raffle_draw", { p_draw_id: skipDrawId });
    if (error) {
      if (/already notified/i.test(error.message)) return { error: "This winner was already notified, so they can't be skipped." };
      // Skipped by a try whose reply got lost: go on to the draw.
      const { data: draw } = await supabase.from("raffle_draws").select("status").eq("id", skipDrawId).maybeSingle<{ status: string }>();
      if (draw?.status !== "skipped") return { error: "Couldn't mark that winner as not here. Please try again." };
    }
  }
  const now = await projectorNow(supabase, eventId);
  if (!now) return { error: "Couldn't spin. Please try again." };
  const waiting = await settleSpin(supabase, now);
  if (waiting) return { error: waiting === "spinning" ? "The wheel is already spinning." : "Couldn't spin. Please try again." };
  // Earlier wins that still stand hear about it now, as on the wheel's own page.
  await notifyWinners(wheelId);
  const { data: drawn, error } = await supabase.rpc("spin_projector_wheel", { p_event_id: eventId, p_wheel_id: wheelId }).maybeSingle<{ draw_id: string }>();
  if (error) {
    if (/nobody/i.test(error.message)) return { error: skipDrawId ? "Nobody else is left to draw on this wheel." : "Nobody is left to draw on this wheel." };
    return { error: say(error, "Couldn't spin. Please try again.") };
  }
  // The last spin of the night: nobody may touch the projector again.
  if (drawn) after(() => announceAfterSpin(drawn.draw_id).catch((e) => console.error("Raffle announcement failed", e)));
  return {};
}

/** The wheel has stopped and the room has seen the winner: the draws list can show them too. */
export async function projectorWinnerSeen(drawId: string): Result {
  const supabase = await officerClient();
  if (!isUuid(drawId)) return { error: "Unknown draw." };
  const { error } = await supabase.rpc("mark_raffle_draw_shown", { p_draw_id: drawId });
  if (error) return { error: "Couldn't update the draw." };
  refresh();
  return {};
}

/** An officer's screen says it's time: whatever is due is announced (the database decides what is). */
export async function announceDueWins(): Result {
  await officerClient();
  after(() => sendDueRaffleWins().catch((e) => console.error("Raffle announcement failed", e)));
  return {};
}

export async function pairScreen(eventId: string, rawCode: string): Result {
  const supabase = await officerClient();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  const code = cleanPairingCode(rawCode);
  if (code.length !== 6) return { error: "The code is the 6 letters on the projector." };
  const { error } = await supabase.rpc("pair_projector_screen", { p_event_id: eventId, p_code: code });
  return error ? { error: say(error, "Couldn't pair that screen. Please try again.") } : {};
}

export async function unpairScreen(eventId: string, screenId: string): Result {
  const supabase = await officerClient();
  if (!isUuid(eventId) || !isUuid(screenId)) return { error: "Unknown screen." };
  const { error } = await supabase.rpc("unpair_projector_screen", { p_event_id: eventId, p_screen_id: screenId });
  return error ? { error: "Couldn't unpair that screen. Please try again." } : {};
}
