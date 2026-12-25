// LOCAL DEMO ONLY (npm run demo): signs in one of the fake accounts. Compiled
// only in demo mode, like page.demo.tsx, and it checks again on every request.
import { NextResponse, type NextRequest } from "next/server";
import { demoEnabled } from "@/lib/e2e";
import { safeNext } from "@/lib/safe-next";
import { createClient } from "@/lib/supabase/server";
import { DEMO_ACCOUNTS, type DemoAccount, demoEmail } from "../accounts";

export async function POST(request: NextRequest) {
  const password = process.env["DEMO_PASSWORD"];
  if (!demoEnabled() || !password) return new NextResponse("Not found", { status: 404 });

  const form = await request.formData();
  const who = String(form.get("who"));
  if (!Object.hasOwn(DEMO_ACCOUNTS, who)) return new NextResponse("Unknown demo account", { status: 400 });
  const next = safeNext(String(form.get("next") ?? "/"));
  // A path, not request.url: that has the address the server listens on, not the one in the browser.
  const to = (path: string) => new NextResponse(null, { status: 303, headers: { Location: path } });

  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });
  const { error } = await supabase.auth.signInWithPassword({ email: demoEmail(who as DemoAccount), password });
  // The same page a deleted account gets after Google (auth/callback).
  if (error?.code === "user_banned") return to(`/login?error=deleted&next=${encodeURIComponent(next)}`);
  if (error) return new NextResponse(`Demo sign-in failed: ${error.message}. Run npm run demo again.`, { status: 401 });
  return to(next);
}
