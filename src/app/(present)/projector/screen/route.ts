import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { parseProjectorPayload, type ScreenReply } from "@/lib/projector";
import { authCookieOptions } from "@/lib/supabase/cookie-options";
import { createClient } from "@/lib/supabase/server";

const COOKIE = "projector_screen";
const noStore = { "Cache-Control": "no-store" };

/**
 * What a screen nobody is signed in on may see: its pairing code, or the view
 * of the event an officer paired it with. The screen's key is a random cookie
 * the page can't read; the database keeps only its hash and decides the rest.
 * It can't change anything. POST from our own pages only, as it sets the cookie.
 */
export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin || !request.headers.get("content-type")?.startsWith("application/json")) {
    return new Response(null, { status: 403, headers: noStore });
  }
  const jar = await cookies();
  const supabase = await createClient();
  const key = jar.get(COOKIE)?.value;
  if (key) {
    const { data, error } = await supabase.rpc("projector_screen_view", { p_token: key });
    if (error) return failed(error.message);
    // Unknown, unpaired or an old code: fall through to a new one.
    if (data?.status !== "gone") return reply(data);
  }
  // A new key each time, so an unpaired screen's old one is never of use again.
  const token = randomBytes(32).toString("base64url");
  const { data, error } = await supabase.rpc("start_projector_screen", { p_token: token });
  if (error) return failed(error.message);
  jar.set(COOKIE, token, { httpOnly: true, sameSite: "strict", secure: authCookieOptions().secure, path: "/projector", maxAge: 60 * 60 * 24 });
  return reply(data);
}

function reply(data: unknown) {
  const r = data as ScreenReply | null;
  if (r?.status !== "waiting" && r?.status !== "ended" && !(r?.status === "paired" && parseProjectorPayload(r.payload))) return failed("unexpected reply");
  return Response.json(r, { headers: noStore });
}

/** The screen keeps what it shows and asks again. */
function failed(message: string) {
  console.error("Projector screen:", message);
  return new Response(null, { status: 503, headers: noStore });
}
