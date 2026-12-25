import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseUrl } from "./env";

/**
 * Supabase with the SECRET key: bypasses RLS. Two uses only: push notifications
 * (lib/push/send.ts: other members' devices, and the reminder log) and saving a
 * looked-up Roblox user ID (lib/verified-roblox.ts). Nothing else may import
 * this (eslint enforces it).
 * Null when SUPABASE_SECRET_KEY isn't set (push is then off).
 */
export function createAdminClient(): SupabaseClient | null {
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) return null;
  return createClient(supabaseUrl, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
