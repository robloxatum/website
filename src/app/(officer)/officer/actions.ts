"use server";

import { refresh } from "next/cache";
import { refreshPublicPages } from "@/lib/refresh-cache";
import { headers } from "next/headers";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { getProfile } from "@/lib/auth";
import { CATEGORY_KEYS } from "@/lib/categories";
import { canExtend, extendedEnd } from "@/lib/event-times";
import { eventVersion, type EventDetails } from "@/lib/event-version";
import { isUuid } from "@/lib/events";
import { normalizeLink, normalizeMessage } from "@/lib/announcement";
import { GAME_SERVERS_MAX, defaultServerLabel, moveId, normalizeGameLabel, normalizeGameLink, normalizeServerHost, sortServers } from "@/lib/game-links";
import { COVER_MIN_HEIGHT, COVER_MIN_WIDTH, COVER_PATH, FLYER_BUCKET, FLYER_MAX_DIMENSION, FLYER_PATH } from "@/lib/flyers";
import { announceAfterSpin, claimRaffleWins, notifyGameLinkLive, notifyRollCall, notifyTeams, sendRaffleWins } from "@/lib/push/send";
import { normalizeRecapUrl } from "@/lib/recap";
import { normalizeTeamName, parseTeamMax, TEAMS_MAX, TEAMS_MIN } from "@/lib/teams";
import { cleanWheelName, wheelNameError, type DrawResult, type Entrant, type RaffleGroups } from "@/lib/raffle";
import { cleanText, questionError } from "@/lib/live-questions";
import { checkPoll, type PollDraft, type PollKind } from "@/lib/live-polls";
import { officerName, shortName } from "@/lib/names";
import { ROLL_CALL_MINUTES } from "@/lib/presence";
import { isRole, type Role } from "@/lib/roles";
import { createClient } from "@/lib/supabase/server";
import type { EventState, OfficerEvent } from "@/lib/types";
import { fromClubInputValue } from "@/lib/time";

// These checks give friendly errors. RLS and the SQL functions are the real gate.
async function requireOfficerAction() {
  const profile = await getProfile();
  if (!profile) redirect("/login?next=/officer");
  if (!profile.is_officer) throw new Error("Officers only");
  return profile;
}

export type EventFormState = { error?: string };

type Supabase = Awaited<ReturnType<typeof createClient>>;

async function objectExists(supabase: Supabase, path: string) {
  try {
    const { data } = await supabase.storage.from(FLYER_BUCKET).exists(path); // exact name; officer RLS
    return data === true;
  } catch {
    return false;
  }
}

/** Delete a flyer or cover file from the bucket (best effort). */
async function removeObject(supabase: Supabase, path: string) {
  if (!FLYER_PATH.test(path) && !COVER_PATH.test(path)) return;
  const { error } = await supabase.storage.from(FLYER_BUCKET).remove([path]);
  if (error) console.error("Failed to delete old image", error.message);
}

type ImageKind = "flyer" | "cover";
const IMAGE_RULES: Record<ImageKind, { path: RegExp; minWidth: number; minHeight: number }> = {
  flyer: { path: FLYER_PATH, minWidth: 1, minHeight: 1 },
  cover: { path: COVER_PATH, minWidth: COVER_MIN_WIDTH, minHeight: COVER_MIN_HEIGHT },
};

/**
 * "<kind>_action" is "keep" (default), "remove", or "replace" with an object the
 * browser already uploaded to Storage (officer RLS). Returns the columns to set
 * (undefined = leave as is), or an error.
 */
function readImageField(formData: FormData, kind: ImageKind) {
  const action = String(formData.get(`${kind}_action`) ?? "keep");
  const rules = IMAGE_RULES[kind];
  if (action === "remove") return { values: { [`${kind}_path`]: null, [`${kind}_width`]: null, [`${kind}_height`]: null }, path: null };
  if (action !== "replace") return { values: undefined, path: undefined };
  const path = String(formData.get(`${kind}_path`) ?? "");
  const width = Number(formData.get(`${kind}_width`));
  const height = Number(formData.get(`${kind}_height`));
  const ok = (n: number, min: number) => Number.isInteger(n) && n >= min && n <= FLYER_MAX_DIMENSION;
  if (!rules.path.test(path) || !ok(width, rules.minWidth) || !ok(height, rules.minHeight)) {
    return { error: `That ${kind} upload didn't work. Please try again.` };
  }
  return { values: { [`${kind}_path`]: path, [`${kind}_width`]: width, [`${kind}_height`]: height }, path };
}

const DETAIL_COLUMNS = "title, location, description, starts_at, ends_at, category, capacity, flyer_path, cover_path, recap_url, updated_at";

/**
 * Saves an event's details, unless somebody changed them since this form was
 * opened (`version`): the second save must not quietly undo the first.
 * Checking in and out, or opening check-in, is no conflict.
 */
async function updateIfUnchanged(
  supabase: Supabase,
  id: string,
  values: Partial<EventDetails>,
  version: string,
): Promise<{ old: EventDetails } | { error: string }> {
  for (let tries = 0; tries < 3; tries++) {
    const { data: now, error: readError } = await supabase.from("events").select(DETAIL_COLUMNS).eq("id", id).maybeSingle<EventDetails & { updated_at: string }>();
    if (readError) return { error: "Couldn't save the event. Please try again." };
    if (!now) return { error: "This event was deleted." };
    // Already exactly this: an earlier save whose reply got lost.
    if (eventVersion(now) !== version && eventVersion({ ...now, ...values }) !== eventVersion(now)) {
      return { error: "Someone else changed this event while you were editing. Copy what you typed, then reload to see their version." };
    }
    // Only if the row is still the one just read; otherwise look again.
    const { data, error } = await supabase.from("events").update(values).eq("id", id).eq("updated_at", now.updated_at).select("id");
    if (error) return { error: "Couldn't save the event. Please try again." };
    if (data.length) return { old: now };
  }
  return { error: "Couldn't save the event. Please try again." };
}

export async function saveEvent(_prev: EventFormState, formData: FormData): Promise<EventFormState> {
  await requireOfficerAction();

  const id = String(formData.get("id") ?? "");
  const title = String(formData.get("title") ?? "").trim();
  const location = String(formData.get("location") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim();
  const startsAt = fromClubInputValue(String(formData.get("starts_at") ?? ""));
  const endsAt = fromClubInputValue(String(formData.get("ends_at") ?? ""));
  const category = String(formData.get("category") ?? "meeting");
  const capacityRaw = String(formData.get("capacity") ?? "").trim();
  const capacity = capacityRaw ? Number(capacityRaw) : null;

  if (!title) return { error: "Give the event a title." };
  if (title.length > 120) return { error: "Title is too long (120 characters max)." };
  if (location.length > 200) return { error: "Location is too long (200 characters max)." };
  if (description.length > 5000) return { error: "Description is too long (5000 characters max)." };
  if (!startsAt || !endsAt) return { error: "Pick a start and end time." };
  if (new Date(endsAt) <= new Date(startsAt)) return { error: "The end time must be after the start time." };
  if (!(CATEGORY_KEYS as string[]).includes(category)) return { error: "Pick a category." };
  if (capacity !== null && (!Number.isInteger(capacity) || capacity < 1 || capacity > 100000)) {
    return { error: "Capacity must be a whole number from 1 to 100,000, or left empty." };
  }

  // Only asked for once the event exists; a form without it leaves it as it is.
  const recapRaw = formData.get("recap_url");
  const recap = recapRaw === null ? null : normalizeRecapUrl(String(recapRaw));
  if (recap && "error" in recap) return { error: recap.error };

  const flyer = readImageField(formData, "flyer");
  if ("error" in flyer) return { error: flyer.error };
  const cover = readImageField(formData, "cover");
  if ("error" in cover) return { error: cover.error };

  const values = { title, location, description, starts_at: startsAt, ends_at: endsAt, category, capacity, ...(recap && { recap_url: recap.url }), ...flyer.values, ...cover.values };
  const supabase = await createClient();

  // Make sure uploaded files really are in the bucket, so the page never shows a broken image.
  for (const [kind, path] of [["flyer", flyer.path], ["cover", cover.path]] as const) {
    if (path && !(await objectExists(supabase, path))) return { error: `The ${kind} upload didn't finish. Please try again.` };
  }

  let eventId = id;
  let old: { flyer_path: string | null; cover_path: string | null } | null = null;
  if (id) {
    if (!isUuid(id)) return { error: "Unknown event." };
    const result = await updateIfUnchanged(supabase, id, values, String(formData.get("version") ?? ""));
    if ("error" in result) return result;
    old = result.old;
  } else {
    // The form picks the new event's id once and sends it with every try, so a
    // try whose reply got lost is recognised instead of making a second event.
    const newId = String(formData.get("new_id") ?? "");
    const { data, error } = await supabase.from("events").insert({ ...values, ...(isUuid(newId) && { id: newId }) }).select("id").single();
    if (error?.code === "23505") {
      // It was created: only bring it up to date with what's in the form now.
      const { data: before } = await supabase.from("events").select("flyer_path, cover_path").eq("id", newId).maybeSingle<NonNullable<typeof old>>();
      const { error: updateError } = await supabase.from("events").update(values).eq("id", newId);
      if (updateError) return { error: "Couldn't save the event. Please try again." };
      old = before;
      eventId = newId;
    } else if (error || !data) {
      return { error: "Couldn't create the event. Please try again." };
    } else {
      eventId = data.id;
    }
  }

  // The event no longer points at the old files: delete them (best effort).
  if (old?.flyer_path && flyer.values && old.flyer_path !== flyer.path) await removeObject(supabase, old.flyer_path);
  if (old?.cover_path && cover.values && old.cover_path !== cover.path) await removeObject(supabase, old.cover_path);

  // The lists, and the event's own cached page.
  refreshPublicPages("events", `/events/${eventId}`);
  redirect(`/officer/events/${eventId}?saved=1`);
}

/** Delete an event nobody attended. With attendance or raffle wins, the database refuses (cancel or archive it instead). */
export async function deleteEvent(eventId: string): Promise<{ error?: string }> {
  await requireOfficerAction();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  const supabase = await createClient();
  const { data } = await supabase
    .from("events")
    .select("flyer_path, cover_path")
    .eq("id", eventId)
    .maybeSingle<{ flyer_path: string | null; cover_path: string | null }>();
  const { error } = await supabase.from("events").delete().eq("id", eventId);
  if (error) {
    if (error.code === "P0001") return { error: "This event has attendance or raffle wins, so it can't be deleted. Archive it instead." };
    return { error: "Couldn't delete the event. Please try again." };
  }
  if (data?.flyer_path) await removeObject(supabase, data.flyer_path);
  if (data?.cover_path) await removeObject(supabase, data.cover_path);
  refreshPublicPages("events", `/events/${eventId}`);
  redirect("/officer");
}

/** Cancel, archive or restore an event. Its attendance stays as it is. */
export async function setEventState(eventId: string, state: EventState): Promise<{ error?: string }> {
  await requireOfficerAction();
  if (!isUuid(eventId) || !["active", "cancelled", "archived"].includes(state)) return { error: "Unknown event." };
  const supabase = await createClient();
  const { data, error } = await supabase.from("events").update({ state }).eq("id", eventId).select("id");
  if (error || !data?.length) return { error: "Couldn't change the event. Please try again." };
  refreshPublicPages("events", `/events/${eventId}`);
  refresh();
  return {};
}

export type CheckinFlags = Pick<OfficerEvent, "state" | "checkin_open" | "checkin_reopened" | "checkin_reopened_until" | "ends_at">;
const CHECKIN_FLAGS = "state, checkin_open, checkin_reopened, checkin_reopened_until, ends_at";

export async function setCheckinOpen(
  eventId: string,
  open: boolean,
): Promise<{ flags?: CheckinFlags; error?: string }> {
  await requireOfficerAction();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_checkin_open", { p_event_id: eventId, p_open: open });
  if (error) return { error: "Couldn't change check-in. Please try again." };
  const { data } = await supabase
    .from("events")
    .select(CHECKIN_FLAGS)
    .eq("id", eventId)
    .single<CheckinFlags>();
  refresh();
  return { flags: data ?? undefined };
}

/**
 * "Extend 30 min": the event ends 30 minutes later (or 30 minutes from now, if
 * it already ended). `endsAt` is the end the officer sees: a second tap, or
 * another officer's, doesn't add 30 more.
 */
export async function extendEvent(eventId: string, endsAt: string): Promise<{ flags?: CheckinFlags; error?: string }> {
  await requireOfficerAction();
  if (!isUuid(eventId) || Number.isNaN(Date.parse(endsAt))) return { error: "Unknown event." };
  if (!canExtend(endsAt)) return { error: "Change the end time in Details instead." };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("events")
    // Open check-in now simply follows the new end time.
    .update({ ends_at: extendedEnd(endsAt), checkin_reopened: false, checkin_reopened_until: null })
    .eq("id", eventId)
    .eq("ends_at", endsAt)
    .eq("state", "active")
    .select(CHECKIN_FLAGS)
    .maybeSingle<CheckinFlags>();
  if (error) return { error: "Couldn't extend the event. Please try again." };
  if (!data) {
    const { data: now } = await supabase.from("events").select(CHECKIN_FLAGS).eq("id", eventId).maybeSingle<CheckinFlags>();
    return { flags: now ?? undefined, error: "The end time was already changed. Check it before extending again." };
  }
  refreshPublicPages("events", `/events/${eventId}`);
  refresh();
  return { flags: data };
}

export async function regenerateCode(eventId: string): Promise<{ error?: string }> {
  await requireOfficerAction();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("regenerate_event_code", { p_event_id: eventId });
  if (error) return { error: "Couldn't make a new code. Please try again." };
  refresh();
  return {};
}

// Manual attendance (owner only). owner_add_attendance() / owner_remove_attendance()
// enforce it in the database; this check only gives a friendlier error.
async function requireOwnerAction() {
  const profile = await requireOfficerAction();
  if (!profile.is_owner) throw new Error("Owner only");
  return profile;
}

export type MemberMatch = { id: string; name: string; short: string; uniqname: string; attended: boolean };

const SEARCH_MAX = 50;

/** Members whose name, nickname or uniqname contains the query, with whether they're already in this event's attendance. */
export async function searchMembersForAttendance(eventId: string, rawQuery: string): Promise<{ matches: MemberMatch[]; error?: string }> {
  await requireOwnerAction();
  if (!isUuid(eventId)) return { matches: [], error: "Unknown event." };
  // Letters, numbers, spaces and . ' _ - only: nothing PostgREST's filter syntax treats specially.
  const q = String(rawQuery ?? "")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} .'_-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SEARCH_MAX);
  if (q.length < 2) return { matches: [] };
  const supabase = await createClient();
  const pattern = `"*${q}*"`;
  const { data, error } = await supabase
    .from("profiles")
    .select("id, full_name, nickname, uniqname")
    .or(`full_name.ilike.${pattern},nickname.ilike.${pattern},uniqname.ilike.${pattern}`)
    .order("full_name", { ascending: true })
    .limit(8)
    .returns<{ id: string; full_name: string; nickname: string | null; uniqname: string }[]>();
  if (error) return { matches: [], error: "Couldn't search members. Please try again." };
  const people = data ?? [];
  const { data: attended } = people.length
    ? await supabase
        .from("attendance")
        .select("user_id")
        .eq("event_id", eventId)
        .in("user_id", people.map((p) => p.id))
        .returns<{ user_id: string }[]>()
    : { data: [] };
  const here = new Set((attended ?? []).map((a) => a.user_id));
  return {
    matches: people.map((p) => ({ id: p.id, name: officerName(p), short: shortName(p), uniqname: p.uniqname, attended: here.has(p.id) })),
  };
}

function manualAttendanceError(error: { code?: string }, fallback: string) {
  if (error.code === "42501") return "Only the owner can do this.";
  if (error.code === "22023") return "That event hasn't started yet.";
  if (error.code === "P0002") return "That member or entry wasn't found.";
  if (error.code === "P0001") return "Only entries added manually can be removed here.";
  return fallback;
}

/** Mark a member as attended (owner only). "already" when they were already in the attendance. */
export async function ownerAddAttendance(eventId: string, userId: string): Promise<{ error?: string; status?: "added" | "already" }> {
  await requireOwnerAction();
  if (!isUuid(eventId) || !isUuid(userId)) return { error: "Unknown member." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("owner_add_attendance", { p_event_id: eventId, p_user_id: userId });
  if (error) return { error: manualAttendanceError(error, "Couldn't mark them as attended. Please try again.") };
  refresh();
  return { status: data === "added" ? "added" : "already" };
}

/** Undo a manual entry (owner only). Real check-ins are refused by the database. */
export async function ownerRemoveAttendance(eventId: string, userId: string): Promise<{ error?: string }> {
  await requireOwnerAction();
  if (!isUuid(eventId) || !isUuid(userId)) return { error: "Unknown record." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("owner_remove_attendance", { p_event_id: eventId, p_user_id: userId });
  if (error) return { error: manualAttendanceError(error, "Couldn't remove that entry. Please try again.") };
  refresh();
  return {};
}

/** Remove a real check-in (owner only), with a reason. The database checks both and logs it. */
export async function removeCheckin(eventId: string, userId: string, reason: string): Promise<{ error?: string }> {
  await requireOwnerAction();
  if (!isUuid(eventId) || !isUuid(userId)) return { error: "Unknown record." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("owner_remove_checkin", { p_event_id: eventId, p_user_id: userId, p_reason: String(reason ?? "") });
  if (error) {
    if (error.code === "42501") return { error: "Only the owner can do this." };
    if (error.code === "22023") return { error: "Give a reason (3 to 300 characters)." };
    if (error.code === "P0002") return { error: "That check-in is already gone. Reload the page." };
    return { error: "Couldn't remove that check-in. Please try again." };
  }
  refresh();
  return {};
}

/** Owner only (enforced by set_member_role()), and never on an owner. */
export async function setMemberRole(userId: string, role: Role): Promise<{ error?: string }> {
  await requireOfficerAction();
  if (!isUuid(userId) || !isRole(role)) return { error: "Unknown member or role." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_member_role", { p_user_id: userId, p_role: role });
  if (error) {
    if (error.code === "42501") return { error: "Only the owner can change roles." };
    if (error.code === "P0002") return { error: "That account is gone. Reload the page." };
    if (/owner's role/i.test(error.message)) return { error: "The owner's role can't be changed." };
    if (/last officer/i.test(error.message)) {
      return { error: "You can't remove the last officer. Make someone else an officer first." };
    }
    return { error: "Couldn't change their role. Please try again." };
  }
  refresh();
  return {};
}

/**
 * Delete a member's account (owner only; enforced by owner_delete_account()):
 * sign-in off and optional data removed; name, attendance and raffle wins stay.
 */
export async function deleteMemberAccount(userId: string): Promise<{ error?: string }> {
  await requireOfficerAction();
  if (!isUuid(userId)) return { error: "Unknown member." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("owner_delete_account", { p_user_id: userId });
  if (error) {
    if (error.code === "42501") return { error: "Only the owner can delete an account." };
    if (error.code === "P0001") return { error: "The owner's account can't be deleted." };
    if (error.code === "P0002") return { error: "Member not found. Reload the page." };
    console.error("Couldn't delete an account", error.code, error.message);
    return { error: "Couldn't delete the account. Please try again." };
  }
  refresh();
  return {};
}

/** Clear a member's nickname, e.g. an inappropriate one (officers only; enforced by clear_nickname()). */
export async function clearNickname(userId: string): Promise<{ error?: string }> {
  await requireOfficerAction();
  if (!isUuid(userId)) return { error: "Unknown member." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("clear_nickname", { p_user_id: userId });
  if (error) return { error: "Couldn't clear the nickname. Please try again." };
  refresh();
  return {};
}

/** Checks an officer's link + label; a blank label becomes the next "Server N". */
function parseServer(rawUrl: string, rawLabel: string, fallbackLabel: string, rawHost: string): { url: string; label: string; host: string | null } | { error: string } {
  const link = normalizeGameLink(rawUrl);
  if ("error" in link) return { error: link.error };
  const label = normalizeGameLabel(rawLabel);
  if ("error" in label) return { error: label.error };
  const host = normalizeServerHost(rawHost);
  if ("error" in host) return { error: host.error };
  return { url: link.url, label: label.label ?? fallbackLabel, host: host.host };
}

/** Add a live game server to the event (officers only; RLS and a 10-server cap enforce it too). */
export async function addGameServer(eventId: string, rawUrl: string, rawLabel: string, rawHost = ""): Promise<{ error?: string }> {
  const officer = await requireOfficerAction();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  const supabase = await createClient();
  const { data: existing, error: readError } = await supabase.from("event_game_servers").select("label, position").eq("event_id", eventId);
  if (readError) return { error: "Couldn't add the server. Please try again." };
  if (existing.length >= GAME_SERVERS_MAX) return { error: `An event can have up to ${GAME_SERVERS_MAX} servers. Remove one first.` };
  const parsed = parseServer(rawUrl, rawLabel, defaultServerLabel(existing), rawHost);
  if ("error" in parsed) return { error: parsed.error };

  const position = existing.reduce((max, s) => Math.max(max, s.position + 1), 0);
  const { error } = await supabase
    .from("event_game_servers")
    .insert({ event_id: eventId, url: parsed.url, label: parsed.label, host: parsed.host, position, updated_by: officer.id });
  if (error) {
    if (/at most 10/i.test(error.message)) return { error: `An event can have up to ${GAME_SERVERS_MAX} servers. Remove one first.` };
    return { error: "Couldn't add the server. Please try again." };
  }
  // The first server going up: push "the game link is live" to checked-in
  // members who want it, after the officer's response is sent.
  if (existing.length === 0) {
    after(() => notifyGameLinkLive(eventId, parsed.label, false, officer.id).catch((e) => console.error("Game link push failed", e)));
  }
  refresh();
  return {};
}

/** Replace a server's link, label and host. */
export async function updateGameServer(serverId: string, rawUrl: string, rawLabel: string, rawHost = ""): Promise<{ error?: string }> {
  const officer = await requireOfficerAction();
  if (!isUuid(serverId)) return { error: "Unknown server." };
  const supabase = await createClient();
  const { data: current } = await supabase.from("event_game_servers").select("label").eq("id", serverId).maybeSingle();
  if (!current) return { error: "That server was removed. Refresh the page." };
  const parsed = parseServer(rawUrl, rawLabel, current.label, rawHost);
  if ("error" in parsed) return { error: parsed.error };
  const { error } = await supabase
    .from("event_game_servers")
    .update({ url: parsed.url, label: parsed.label, host: parsed.host, updated_at: new Date().toISOString(), updated_by: officer.id })
    .eq("id", serverId);
  if (error) return { error: "Couldn't save the server. Please try again." };
  refresh();
  return {};
}

/** Mark a server full (members see it greyed out) or open again. */
export async function setGameServerFull(serverId: string, full: boolean): Promise<{ error?: string }> {
  const officer = await requireOfficerAction();
  if (!isUuid(serverId)) return { error: "Unknown server." };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("event_game_servers")
    .update({ is_full: full, updated_at: new Date().toISOString(), updated_by: officer.id })
    .eq("id", serverId)
    .select("id");
  if (error || !data?.length) return { error: "Couldn't update the server. Please try again." };
  refresh();
  return {};
}

/** Move a server one place up or down in the list members see. */
export async function moveGameServer(eventId: string, serverId: string, direction: -1 | 1): Promise<{ error?: string }> {
  await requireOfficerAction();
  if (!isUuid(eventId) || !isUuid(serverId) || (direction !== -1 && direction !== 1)) return { error: "Unknown server." };
  const supabase = await createClient();
  const { data, error: readError } = await supabase.from("event_game_servers").select("id, position, created_at").eq("event_id", eventId);
  if (readError) return { error: "Couldn't reorder the servers. Please try again." };
  const ids = moveId(sortServers(data).map((s) => s.id), serverId, direction);
  const { error } = await supabase.rpc("reorder_game_servers", { p_event_id: eventId, p_ids: ids });
  if (error) return { error: "Couldn't reorder the servers. Please try again." };
  refresh();
  return {};
}

/** Take a server down. */
export async function removeGameServer(serverId: string): Promise<{ error?: string }> {
  await requireOfficerAction();
  if (!isUuid(serverId)) return { error: "Unknown server." };
  const supabase = await createClient();
  const { error } = await supabase.from("event_game_servers").delete().eq("id", serverId);
  if (error) return { error: "Couldn't remove the server. Please try again." };
  refresh();
  return {};
}

export type AnnouncementFormState = { error?: string; published?: boolean; cleared?: boolean };

/** Our own hosts, so a full link to this site is stored as a path. */
async function siteHosts() {
  const hosts = new Set<string>();
  const host = (await headers()).get("host")?.split(":")[0];
  if (host) hosts.add(host);
  try {
    if (process.env.NEXT_PUBLIC_SITE_URL) hosts.add(new URL(process.env.NEXT_PUBLIC_SITE_URL).hostname);
  } catch {}
  return [...hosts];
}

/** Publish (replacing any current announcement) or clear the site banner. */
export async function saveAnnouncement(_prev: AnnouncementFormState, formData: FormData): Promise<AnnouncementFormState> {
  await requireOfficerAction();
  const supabase = await createClient();

  if (formData.get("intent") === "clear") {
    const { error } = await supabase.from("announcements").delete().not("id", "is", null);
    if (error) return { error: "Couldn't clear the announcement. Please try again." };
    refreshPublicPages("announcement");
    return { cleared: true };
  }

  const message = normalizeMessage(String(formData.get("message") ?? ""));
  if ("error" in message) return { error: message.error };
  const link = normalizeLink(String(formData.get("link") ?? ""), await siteHosts());
  if ("error" in link) return { error: link.error };
  const style = formData.get("style") === "urgent" ? "urgent" : "info";
  const hideRaw = String(formData.get("hide_after") ?? "").trim();
  let hideAfter: string | null = null;
  if (hideRaw) {
    hideAfter = fromClubInputValue(hideRaw);
    if (!hideAfter) return { error: "Pick a valid date and time for “Hide after”." };
    if (new Date(hideAfter).getTime() <= Date.now()) return { error: "“Hide after” must be in the future." };
  }

  // One announcement at a time: replace it in one step, so the old one is only
  // gone once the new one is saved. A new id means visitors who dismissed the
  // old one see this one.
  const values = { message: message.message, link: link.link, style, hide_after: hideAfter };
  const { data: replaced, error: replaceError } = await supabase
    .from("announcements")
    .update({ ...values, id: crypto.randomUUID(), created_at: new Date().toISOString() })
    .not("id", "is", null)
    .select("id");
  if (replaceError) return { error: "Couldn't publish the announcement. The current one is still up. Please try again." };
  const { error } = replaced.length ? { error: null } : await supabase.from("announcements").insert(values);
  if (error) return { error: "Couldn't publish the announcement. Please try again." };
  refreshPublicPages("announcement");
  return { published: true };
}

export type RaffleFormState = { error?: string; created?: number; name?: string };

/**
 * New raffle wheel at an event, with who it includes besides regular members
 * (officers only; create_raffle_wheel() enforces it, and the groups are fixed after).
 */
export async function createRaffleWheel(eventId: string, _prev: RaffleFormState, formData: FormData): Promise<RaffleFormState> {
  await requireOfficerAction();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  const name = cleanWheelName(formData.get("name"));
  const problem = wheelNameError(name);
  if (problem) return { error: problem, name };
  const supabase = await createClient();
  const on = (field: string) => formData.get(field) === "on";
  const groups: RaffleGroups = { include_committee: on("committee"), include_directors: on("directors"), include_officers: on("officers") };
  // Trying again after a lost reply (RaffleCreateForm sends the wheels it knew
  // of at the first try): if a new one has this name and groups, that try worked.
  const known = formData.get("known");
  if (typeof known === "string") {
    const { data } = await supabase.from("raffle_wheels").select("id").eq("event_id", eventId).eq("name", name).match(groups).returns<{ id: string }[]>();
    if (data?.some((w) => !known.split(",").includes(w.id))) {
      refresh();
      return { created: Date.now() };
    }
  }
  const { error } = await supabase.rpc("create_raffle_wheel", {
    p_event_id: eventId,
    p_name: name,
    p_include_committee: groups.include_committee,
    p_include_directors: groups.include_directors,
    p_include_officers: groups.include_officers,
  });
  if (error) return { error: "Couldn't create the wheel. Please try again.", name };
  refresh();
  return { created: Date.now() };
}

export type DrawResponse = {
  /** The winner the server drew. */
  draw?: DrawResult;
  /** Who was on the wheel for this draw ("First L."), for the animation. */
  pool?: Entrant[];
  /** The "not here" winner is off the wheel, even if nobody was drawn after. */
  skipped?: boolean;
  error?: string;
};

async function drawFrom(supabase: Supabase, wheelId: string, redraw: boolean): Promise<DrawResponse> {
  // The wheel's earlier wins that still stand get their "You won" push now,
  // before this draw (so it isn't included), sent after the response.
  const wins = await claimRaffleWins(wheelId);
  if (wins.length) after(() => sendRaffleWins(wins).catch((e) => console.error("Raffle push failed", e)));
  const { data } = await supabase.rpc("raffle_entrants", { p_wheel_id: wheelId });
  const entrants = Array.isArray(data) ? (data as Entrant[]) : [];
  const { data: drawn, error } = await supabase
    .rpc("spin_raffle_wheel", { p_wheel_id: wheelId })
    .maybeSingle<DrawResult>();
  if (error || !drawn) {
    if (/nobody left/i.test(error?.message ?? "")) {
      return { error: redraw ? "Nobody else is left to draw on this wheel." : "Nobody is left to draw on this wheel." };
    }
    return { error: "Couldn't draw a winner. Please try again." };
  }
  // The last spin of the night: nobody may touch this screen again.
  after(() => announceAfterSpin(drawn.draw_id).catch((e) => console.error("Raffle announcement failed", e)));
  const pool = entrants;
  if (!pool.some((e) => e.user_id === drawn.user_id)) {
    // A saved winner is off the wheel already: put them back in name order.
    pool.push({ user_id: drawn.user_id, name: drawn.name });
    pool.sort((a, b) => a.name.localeCompare(b.name));
  }
  return { draw: drawn, pool };
}

/**
 * Spin: the server draws the winner; the projector only animates to it. If the
 * last draw was saved but never shown (its reply got lost), that winner comes
 * back instead. `shownDrawId`: the winner on the screen now.
 */
export async function drawRaffleWinner(wheelId: string, shownDrawId: string | null): Promise<DrawResponse> {
  await requireOfficerAction();
  if (!isUuid(wheelId) || (shownDrawId !== null && !isUuid(shownDrawId))) return { error: "Unknown wheel." };
  const supabase = await createClient();
  if (shownDrawId) {
    // The projector tells the database itself, but that can get lost too.
    const { error } = await supabase.rpc("mark_raffle_draw_shown", { p_draw_id: shownDrawId });
    if (error) return { error: "Couldn't draw a winner. Please try again." };
  }
  return drawFrom(supabase, wheelId, false);
}

/**
 * "Not here? Draw again": the draw becomes skipped (not a win) and a new
 * winner is drawn. The database takes a skipped member off this wheel for
 * good (a new wheel puts them back in).
 */
export async function skipAndRedraw(wheelId: string, drawId: string): Promise<DrawResponse> {
  await requireOfficerAction();
  if (!isUuid(wheelId) || !isUuid(drawId)) return { error: "Unknown draw." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("skip_raffle_draw", { p_draw_id: drawId });
  if (error) {
    // The database refuses once the "You won" notification has gone out.
    if (/already notified/i.test(error.message)) return { error: "This winner was already notified, so they can't be skipped." };
    // Skipped by a try whose reply got lost: go on to the draw.
    const { data: draw } = await supabase.from("raffle_draws").select("status").eq("id", drawId).maybeSingle<{ status: string }>();
    if (draw?.status !== "skipped") return { error: "Couldn't mark that draw as skipped. Please try again." };
  }
  return { ...(await drawFrom(supabase, wheelId, true)), skipped: true };
}

/** The winner's full name, when an officer clicks "First L." on the projector. */
export async function revealRaffleWinner(drawId: string): Promise<{ name?: string; error?: string }> {
  await requireOfficerAction();
  if (!isUuid(drawId)) return { error: "Unknown draw." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("raffle_winner_full_name", { p_draw_id: drawId });
  if (error || typeof data !== "string") return { error: "Couldn't load the name." };
  return { name: data };
}

/** Rename a wheel (officers only; rename_raffle_wheel() enforces it). */
export async function renameRaffleWheel(wheelId: string, rawName: string): Promise<{ error?: string }> {
  await requireOfficerAction();
  if (!isUuid(wheelId)) return { error: "Unknown wheel." };
  const name = cleanWheelName(rawName);
  const problem = wheelNameError(name);
  if (problem) return { error: problem };
  const supabase = await createClient();
  const { error } = await supabase.rpc("rename_raffle_wheel", { p_wheel_id: wheelId, p_name: name });
  if (error) return { error: "Couldn't rename the wheel. Please try again." };
  refresh();
  return {};
}

/** Delete a wheel nobody has won yet (delete_raffle_wheel() refuses otherwise). */
export async function deleteRaffleWheel(wheelId: string): Promise<{ error?: string }> {
  await requireOfficerAction();
  if (!isUuid(wheelId)) return { error: "Unknown wheel." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_raffle_wheel", { p_wheel_id: wheelId });
  if (error) {
    if (/has winners/i.test(error.message)) {
      return { error: "Someone has already won this wheel, so it can't be deleted. It stays in the list as the record of who won." };
    }
    return { error: "Couldn't delete the wheel. Please try again." };
  }
  refresh();
  return {};
}

export type AskFormState = { error?: string; asked?: number; text?: string };

/** Ask a live question at an event (officers only; ask_event_question() enforces it). */
export async function askQuestion(eventId: string, _prev: AskFormState, formData: FormData): Promise<AskFormState> {
  await requireOfficerAction();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  const text = cleanText(formData.get("question"));
  const problem = questionError(text);
  if (problem) return { error: problem, text };
  const supabase = await createClient();
  const { error } = await supabase.rpc("ask_event_question", { p_event_id: eventId, p_text: text });
  if (error) {
    if (/close the open question/i.test(error.message)) return { error: "Close the open question first.", text };
    if (/event is over/i.test(error.message)) return { error: `${error.message}.`, text };
    return { error: "Couldn't ask the question. Please try again.", text };
  }
  refresh();
  return { asked: Date.now() };
}

/** Close the open question: the popup disappears for everyone and answers stop. */
export async function closeQuestion(questionId: string): Promise<{ error?: string }> {
  await requireOfficerAction();
  if (!isUuid(questionId)) return { error: "Unknown question." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("close_event_question", { p_question_id: questionId });
  if (error) return { error: "Couldn't close the question. It may already be closed; refresh the page." };
  refresh();
  return {};
}

/**
 * Delete a question and all its answers, for good. An open question is closed
 * by this: the members' popup and the projector update live.
 */
export async function deleteQuestion(questionId: string): Promise<{ error?: string }> {
  await requireOfficerAction();
  if (!isUuid(questionId)) return { error: "Unknown question." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_event_question", { p_question_id: questionId });
  if (error) return { error: "Couldn't delete the question. It may already be gone; refresh the page." };
  refresh();
  return {};
}

/** Show an answer on the projector, or hide it. */
export async function setAnswerShown(answerId: string, show: boolean): Promise<{ error?: string }> {
  await requireOfficerAction();
  if (!isUuid(answerId)) return { error: "Unknown answer." };
  const supabase = await createClient();
  const { error } = await supabase.rpc(show ? "show_question_answer" : "hide_question_answer", { p_answer_id: answerId });
  if (error) return { error: `Couldn't ${show ? "show" : "hide"} that answer. Please try again.` };
  return {};
}

export type PollFormState = { error?: string; created?: number; draft?: PollDraft };

/**
 * Create a poll at an event, as a draft (officers only; create_event_poll()
 * enforces it and every rule). Form fields: question, kind, option (repeated),
 * max_picks ("" = any number), correct (the correct option's index, quiz only).
 */
export async function createPoll(eventId: string, _prev: PollFormState, formData: FormData): Promise<PollFormState> {
  await requireOfficerAction();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  const maxRaw = String(formData.get("max_picks") ?? "");
  const correctRaw = String(formData.get("correct") ?? "");
  const { poll, error: problem } = checkPoll({
    question: String(formData.get("question") ?? ""),
    kind: String(formData.get("kind") ?? "") as PollKind,
    options: formData.getAll("option").map(String),
    maxPicks: maxRaw === "" ? null : Number(maxRaw),
    correct: correctRaw === "" ? null : Number(correctRaw),
  });
  if (problem) return { error: problem, draft: poll };
  const supabase = await createClient();
  const { error } = await supabase.rpc("create_event_poll", {
    p_event_id: eventId,
    p_question: poll.question,
    p_kind: poll.kind,
    p_options: poll.kind === "rating" ? null : poll.options,
    p_max_picks: poll.maxPicks,
    // The database counts options from 1.
    p_correct: poll.correct === null ? null : poll.correct + 1,
  });
  if (error) {
    if (error.code === "22023") return { error: `${error.message}.`, draft: poll };
    return { error: "Couldn't create the poll. Please try again.", draft: poll };
  }
  refresh();
  return { created: Date.now() };
}

type PollAction = "open" | "close" | "reveal" | "delete";
const POLL_RPC: Record<PollAction, string> = {
  open: "open_event_poll",
  close: "close_event_poll",
  reveal: "reveal_event_poll",
  delete: "delete_event_poll",
};

/** Open, close, reveal (quiz) or delete a poll. The database checks it's an officer. */
export async function pollAction(pollId: string, action: PollAction): Promise<{ error?: string }> {
  await requireOfficerAction();
  if (!isUuid(pollId) || !(action in POLL_RPC)) return { error: "Unknown poll." };
  const supabase = await createClient();
  const { error } = await supabase.rpc(POLL_RPC[action], { p_poll_id: pollId });
  if (error) {
    // The database's own messages are written for people (no ids or data in them).
    if (error.code === "P0001") return { error: `${error.message}.` };
    return { error: `Couldn't ${action} the poll. It may have changed; refresh the page.` };
  }
  refresh();
  return {};
}

/** Show a poll's results while people vote (or not). Only before voting starts; off any time. */
export async function setPollLiveResults(pollId: string, on: boolean): Promise<{ error?: string }> {
  await requireOfficerAction();
  if (!isUuid(pollId)) return { error: "Unknown poll." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_poll_live_results", { p_poll_id: pollId, p_on: on === true });
  if (error) return { error: error.code === "P0001" ? `${error.message}.` : "Couldn't change the poll. It may have changed; refresh the page." };
  refresh();
  return {};
}

// ---------------------------------------------------------------------------
// Event teams. The SQL functions are the gate (officers only; Add to team is
// owner only); these give friendly errors. The Teams panel and the projector
// re-read through event_teams_overview() (live, on team:<event id>).
// ---------------------------------------------------------------------------

type TeamResult = Promise<{ error?: string }>;

function teamError(error: { code?: string; message?: string }, fallback: string) {
  if (error.code === "42501") return /owner/i.test(error.message ?? "") ? "Only the owner can do this." : "Officers only.";
  if (error.code === "P0001" || error.code === "22023") return error.message ?? fallback; // the database's own wording
  if (error.code === "P0002") return error.message ?? "That wasn't found. Reload and try again.";
  return fallback;
}

/** Tell members who were just put on a team (after the response; game link notifications only). */
function pushTeams(eventId: string, placed: unknown) {
  const ids = Array.isArray(placed) ? placed.filter((id): id is string => typeof id === "string") : [];
  if (ids.length) after(() => notifyTeams(eventId, ids).catch((e) => console.error("Team push failed", e)));
}

export async function setTeamCount(eventId: string, count: number): TeamResult {
  await requireOfficerAction();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  if (!Number.isInteger(count) || count < TEAMS_MIN || count > TEAMS_MAX) return { error: `Choose ${TEAMS_MIN} to ${TEAMS_MAX} teams.` };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_event_team_count", { p_event_id: eventId, p_count: count });
  return error ? { error: teamError(error, "Couldn't change the number of teams.") } : {};
}

export async function renameTeam(teamId: string, rawName: string): TeamResult {
  await requireOfficerAction();
  if (!isUuid(teamId)) return { error: "Unknown team." };
  const name = normalizeTeamName(rawName);
  if ("error" in name) return { error: name.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("rename_event_team", { p_team_id: teamId, p_name: name.name });
  return error ? { error: teamError(error, "Couldn't rename the team.") } : {};
}

/** Set a team's private server link (https roblox.com only) and whose server it is; empty values clear them. */
export async function setTeamServer(teamId: string, rawUrl: string, rawHost: string): TeamResult {
  await requireOfficerAction();
  if (!isUuid(teamId)) return { error: "Unknown team." };
  let url: string | null = null;
  if (String(rawUrl ?? "").trim()) {
    const link = normalizeGameLink(rawUrl);
    if ("error" in link) return { error: link.error };
    url = link.url;
  }
  const host = normalizeServerHost(rawHost);
  if ("error" in host) return { error: host.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_event_team_server", { p_team_id: teamId, p_url: url, p_host: host.host });
  return error ? { error: teamError(error, "Couldn't save the link.") } : {};
}

/** Set a team's size limit (1–200), or clear it with an empty value. Takes nobody off. */
export async function setTeamMax(teamId: string, raw: string): TeamResult {
  await requireOfficerAction();
  if (!isUuid(teamId)) return { error: "Unknown team." };
  const parsed = parseTeamMax(raw);
  if ("error" in parsed) return { error: parsed.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_event_team_max", { p_team_id: teamId, p_max: parsed.max });
  return error ? { error: teamError(error, "Couldn't save the limit.") } : {};
}

/** The database refused because the team is at its limit (ask "Move anyway?"). */
const isTeamFullError = (error: { code?: string; hint?: string }) => error.code === "P0001" && error.hint === "team_full";

export async function updateTeamSettings(
  eventId: string,
  patch: { locked?: boolean; auto_assign?: boolean; include_officers?: boolean },
): TeamResult {
  await requireOfficerAction();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  const bool = (v: unknown) => (typeof v === "boolean" ? v : null);
  const supabase = await createClient();
  const { error } = await supabase.rpc("update_event_team_settings", {
    p_event_id: eventId,
    p_locked: bool(patch.locked),
    p_auto_assign: bool(patch.auto_assign),
    p_include_officers: bool(patch.include_officers),
  });
  return error ? { error: teamError(error, "Couldn't change the team settings.") } : {};
}

/** Randomly assign / Reshuffle (server-side randomness; refused while locked). Locks the teams. */
export async function shuffleTeams(eventId: string): TeamResult {
  await requireOfficerAction();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("shuffle_event_teams", { p_event_id: eventId });
  if (error) return { error: teamError(error, "Couldn't assign teams.") };
  pushTeams(eventId, data);
  return {};
}

export async function assignNewcomers(eventId: string): Promise<{ error?: string; placed?: number }> {
  await requireOfficerAction();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("assign_event_team_newcomers", { p_event_id: eventId });
  if (error) return { error: teamError(error, "Couldn't assign the newcomers.") };
  pushTeams(eventId, data);
  return { placed: Array.isArray(data) ? data.length : 0 };
}

/**
 * Move a member to another team, or take them off their team (teamId null).
 * Into a full team only with override (else `full`, to ask "Move anyway?").
 */
export async function moveTeamMember(
  eventId: string,
  userId: string,
  teamId: string | null,
  override = false,
): Promise<{ error?: string; full?: boolean }> {
  await requireOfficerAction();
  if (!isUuid(eventId) || !isUuid(userId) || (teamId !== null && !isUuid(teamId))) return { error: "Unknown member or team." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("move_event_team_member", {
    p_event_id: eventId,
    p_user_id: userId,
    p_team_id: teamId,
    p_override: override === true,
  });
  if (error) return { error: teamError(error, "Couldn't move them."), full: isTeamFullError(error) || undefined };
  if (teamId) pushTeams(eventId, [userId]);
  return {};
}

/** Owner only: mark someone attended (manual entry) and put them on a team, in one step. */
export async function ownerAddToTeam(
  eventId: string,
  userId: string,
  teamId: string,
  override = false,
): Promise<{ error?: string; full?: boolean; status?: "added" | "already" }> {
  await requireOwnerAction();
  if (!isUuid(eventId) || !isUuid(userId) || !isUuid(teamId)) return { error: "Unknown member or team." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("owner_add_to_team", {
    p_event_id: eventId,
    p_user_id: userId,
    p_team_id: teamId,
    p_override: override === true,
  });
  if (error) {
    if (isTeamFullError(error)) return { error: teamError(error, "That team is full."), full: true };
    if (error.code === "22023") return { error: "That event hasn't started yet." };
    return { error: teamError(error, "Couldn't add them to the team.") };
  }
  pushTeams(eventId, [userId]);
  refresh(); // the attendance list changed too
  return { status: data === "added" ? "added" : "already" };
}

export async function deleteTeams(eventId: string): TeamResult {
  await requireOfficerAction();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_event_teams", { p_event_id: eventId });
  return error ? { error: teamError(error, "Couldn't remove the teams.") } : {};
}

// ---------------------------------------------------------------------------
// Who is still here. The SQL functions are the gate (officers only) and move
// people off and back onto teams. Attendance never changes.
// ---------------------------------------------------------------------------

/** "Still here?" to everyone checked in: a popup on Play, and a push. */
export async function startRollCall(eventId: string, minutes: number): TeamResult {
  const officer = await requireOfficerAction();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  if (!(ROLL_CALL_MINUTES as readonly number[]).includes(minutes)) return { error: "Choose how long the roll call runs." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("start_roll_call", { p_event_id: eventId, p_minutes: minutes });
  if (error) return { error: teamError(error, "Couldn't start the roll call.") };
  after(() => notifyRollCall(eventId, minutes, officer.id).catch((e) => console.error("Roll call push failed", e)));
  return {};
}

export async function endRollCall(eventId: string): TeamResult {
  await requireOfficerAction();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("end_roll_call", { p_event_id: eventId });
  return error ? { error: teamError(error, "Couldn't end the roll call.") } : {};
}

export async function clearRollCall(eventId: string): TeamResult {
  await requireOfficerAction();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("clear_roll_call", { p_event_id: eventId });
  return error ? { error: teamError(error, "Couldn't clear the roll call.") } : {};
}

export async function markNoAnswerLeft(eventId: string): TeamResult {
  await requireOfficerAction();
  if (!isUuid(eventId)) return { error: "Unknown event." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("mark_no_answer_left", { p_event_id: eventId });
  return error ? { error: teamError(error, "Couldn't mark them as left.") } : {};
}

/** Mark someone checked in as here or left, or undo that (null). */
export async function setPresence(eventId: string, userId: string, status: "here" | "left" | null): TeamResult {
  await requireOfficerAction();
  if (!isUuid(eventId) || !isUuid(userId) || (status !== null && status !== "here" && status !== "left")) return { error: "Unknown member." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_event_presence", { p_event_id: eventId, p_user_id: userId, p_status: status });
  return error ? { error: teamError(error, "Couldn't save that.") } : {};
}
