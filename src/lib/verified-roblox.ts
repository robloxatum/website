import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Saves the Roblox user ID our server just looked up for a member's saved
 * username. Members can't set it themselves (20261231000400_verified_fields.sql),
 * so this uses the secret key, for this one function. If it can't, the ID stays
 * empty and the avatar is found from the username instead.
 */
export async function saveVerifiedRobloxId(userId: string, username: string, robloxUserId: number): Promise<void> {
  const db = createAdminClient();
  if (!db) return;
  const { error } = await db.rpc("set_verified_roblox_id", { p_user_id: userId, p_username: username, p_roblox_user_id: robloxUserId });
  if (error) console.error("Couldn't save a Roblox user ID", error.message);
}
