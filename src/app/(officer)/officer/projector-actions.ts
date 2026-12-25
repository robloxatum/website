"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { getProfile } from "@/lib/auth";
import { isUuid } from "@/lib/events";
import { cleanPairingCode, isProjectorView, spinIsOver, type ProjectorView } from "@/lib/projector";
import { claimRaffleWins, sendRaffleWins } from "@/lib/push/send";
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

type Now = { view: string; item_id: string | null; spin: { draw_id: string; epic: boolean } | null; spun_at: string | null };

export async function showOnProjector(
  eventId: string,
  view: ProjectorView,
  itemId: string | null = null,
  options: { results?: boolean; cloud?: boolean; epic?: boolean } = {},
): Result {
  const supabase = await officerClient();
  if (!isUuid(eventId) || !isProjectorView(view) || (itemId !== null && !isUuid(itemId))) return { error: "Unknown view." };
  const { data: before } = await supabase.from("event_projector").select("view, item_id, spin, spun_at").eq("event_id", eventId).maybeSingle<Now>();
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
    if (before.spin && before.spun_at && spinIsOver({ epic: before.spin.epic, age_ms: Date.now() - Date.parse(before.spun_at) })) {
      await supabase.rpc("mark_raffle_draw_shown", { p_draw_id: before.spin.draw_id });
    }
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

/** Spin the wheel on the projector. `shownDrawId`: the winner on it now; `skip`: they're not here, so off the wheel first. */
export async function spinOnProjector(eventId: string, wheelId: string, shownDrawId: string | null, skip = false): Result {
  const supabase = await officerClient();
  if (!isUuid(eventId) || !isUuid(wheelId) || (shownDrawId !== null && !isUuid(shownDrawId))) return { error: "Unknown wheel." };
  if (shownDrawId) {
    const { error } = await supabase.rpc(skip ? "skip_raffle_draw" : "mark_raffle_draw_shown", { p_draw_id: shownDrawId });
    if (error) {
      if (/already notified/i.test(error.message)) return { error: "This winner was already notified, so they can't be skipped." };
      if (skip) {
        // Skipped by a try whose reply got lost: go on to the draw.
        const { data: draw } = await supabase.from("raffle_draws").select("status").eq("id", shownDrawId).maybeSingle<{ status: string }>();
        if (draw?.status !== "skipped") return { error: "Couldn't mark that winner as not here. Please try again." };
      } else return { error: "Couldn't spin. Please try again." };
    }
  }
  // Earlier wins that still stand hear about it now, as on the wheel's own page.
  await notifyWinners(wheelId);
  const { error } = await supabase.rpc("spin_projector_wheel", { p_event_id: eventId, p_wheel_id: wheelId });
  if (error) {
    if (/nobody/i.test(error.message)) return { error: skip ? "Nobody else is left to draw on this wheel." : "Nobody is left to draw on this wheel." };
    return { error: say(error, "Couldn't spin. Please try again.") };
  }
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
