// Only public values here: the project URL and the publishable (or anon) key.
// The secret key (SUPABASE_SECRET_KEY) is only used on the
// server, in the few places admin.ts lists.
export const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
export const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;

if (!supabaseUrl || !supabaseKey) {
  throw new Error(
    "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY. See README.md.",
  );
}
