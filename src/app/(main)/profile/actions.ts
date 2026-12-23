"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { getProfile, getUser } from "@/lib/auth";
import { cleanNickname, NICKNAME_RULES, nicknameError } from "@/lib/names";
import { headshotFor, lookupRobloxUser } from "@/lib/roblox";
import { safeNext } from "@/lib/safe-next";
import { createClient } from "@/lib/supabase/server";

export type ProfileFormState = { error?: string; saved?: boolean; notice?: string };

const ROBLOX_USERNAME = /^[A-Za-z0-9_]{3,20}$/;
const USERNAME_RULES = "Roblox usernames are 3–20 characters: letters, numbers and underscores.";

function cleanUsername(raw: unknown) {
  return String(raw ?? "").trim().replace(/^@/, "");
}

export type RobloxPreview =
  | { status: "found"; name: string; displayName: string; headshot: string | null }
  | { status: "not_found" | "unavailable" | "invalid" | "rate_limited"; message: string };

const TOO_MANY_LOOKUPS = "You've checked a lot of Roblox usernames in the last minute. Wait a minute and try again.";

/**
 * About 20 Roblox lookups a minute per member (counted in the database, so it
 * holds across server instances). False once they're over; true if the check
 * itself fails.
 */
async function takeRobloxLookup() {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("take_roblox_lookup");
  if (error) {
    // The check itself failed (database hiccup): don't blame the member.
    console.error("Couldn't check the Roblox lookup limit", error.message);
    return true;
  }
  return data === true;
}

/**
 * "Is this you?" check before saving: the Roblox account a username belongs
 * to, with its current headshot. Only catches typos; it proves nothing.
 * Signed-in members only, so this isn't an open proxy to Roblox.
 */
export async function previewRobloxUser(rawUsername: string): Promise<RobloxPreview> {
  if (!(await getUser())) return { status: "unavailable", message: "Please sign in again." };
  const username = cleanUsername(rawUsername);
  if (!ROBLOX_USERNAME.test(username)) return { status: "invalid", message: USERNAME_RULES };
  if (!(await takeRobloxLookup())) return { status: "rate_limited", message: TOO_MANY_LOOKUPS };

  const result = await lookupRobloxUser(username);
  if (result.status === "not_found") {
    return { status: "not_found", message: `We couldn't find a Roblox user called “${username}”. Check the spelling.` };
  }
  if (result.status === "unavailable") {
    return { status: "unavailable", message: "We couldn't reach Roblox to check that username. You can still save it." };
  }
  const { user } = result;
  return {
    status: "found",
    name: user.name,
    displayName: user.displayName,
    headshot: await headshotFor({ roblox_user_id: user.id }),
  };
}

export async function saveProfile(
  _prev: ProfileFormState,
  formData: FormData,
): Promise<ProfileFormState> {
  const user = await getUser();
  if (!user) redirect("/login");

  // Name and uniqname aren't editable (they come from the U-M Google account).
  const nickname = cleanNickname(formData.get("nickname"));
  let roblox = cleanUsername(formData.get("roblox_username"));
  const onboarding = formData.get("mode") === "welcome";

  const nickProblem = nicknameError(nickname);
  if (nickProblem) return { error: nickProblem };
  if (roblox && !ROBLOX_USERNAME.test(roblox)) return { error: USERNAME_RULES };

  // Resolve the Roblox user ID server-side (never trusted from the browser).
  // Unchanged username: keep the ID we have. Roblox unreachable: save the
  // username anyway; the avatar is looked up from it later.
  let robloxUserId: number | null = null;
  let notice: string | undefined;
  if (roblox) {
    const current = await getProfile();
    if (current?.roblox_user_id && current.roblox_username?.toLowerCase() === roblox.toLowerCase()) {
      robloxUserId = current.roblox_user_id;
    } else {
      if (!(await takeRobloxLookup())) return { error: TOO_MANY_LOOKUPS };
      const result = await lookupRobloxUser(roblox);
      if (result.status === "not_found") {
        return { error: `We couldn't find a Roblox user called “${roblox}”. Check the spelling.` };
      }
      if (result.status === "found") {
        robloxUserId = result.user.id;
        roblox = result.user.name || roblox; // Roblox's own capitalization
      } else {
        notice = "We couldn't reach Roblox just now, so your avatar may take a little while to appear.";
      }
    }
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("profiles")
    .update({
      nickname: nickname || null,
      roblox_username: roblox || null,
      roblox_user_id: robloxUserId,
      ...(onboarding ? { onboarded_at: new Date().toISOString() } : {}),
    })
    .eq("id", user.id);

  if (error) {
    return { error: error.code === "23514" ? NICKNAME_RULES : "Couldn't save your profile. Please try again." };
  }

  if (onboarding) redirect(safeNext(String(formData.get("next") ?? "/")));
  refresh(); // the header shows the new avatar and nickname
  return { saved: true, notice };
}

/**
 * Delete my account: public.delete_my_account() turns off the caller's sign-in
 * and removes their optional data; their name and attendance stay for
 * university verification (the migration lists what). It takes no arguments,
 * so it can only ever act on the caller; the owner is refused there.
 */
export async function deleteAccount(): Promise<{ error: string }> {
  if (!(await getUser())) redirect("/login");
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_my_account");
  if (error) {
    // P0001: our own message (the owner).
    if (error.code === "P0001") return { error: `${error.message}.` };
    console.error("Couldn't delete an account", error.code, error.message);
    return { error: "Couldn't delete your account. Please try again, or email us." };
  }
  // The session is already gone from the database; this clears the cookie.
  await supabase.auth.signOut({ scope: "local" });
  redirect("/login?deleted=1");
}
