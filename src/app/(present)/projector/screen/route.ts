import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { after } from "next/server";
import { parseProjectorPayload, type ScreenReply } from "@/lib/projector";
import { sendDueRaffleWins } from "@/lib/push/send";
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
    if (data?.status !== "gone") {
      announceIfDue(data);
      return reply(data);
    }
  }
  // A new key each time, so an unpaired screen's old one is never of use again.
  const token = randomBytes(32).toString("base64url");
  const { data, error } = await supabase.rpc("start_projector_screen", { p_token: token });
  if (error) return failed(error.message);
  jar.set(COOKIE, token, { httpOnly: true, sameSite: "strict", secure: authCookieOptions().secure, path: "/projector", maxAge: 60 * 60 * 24 });
  return reply(data);
}

/** Old enough that its win is due, on every screen's clock but the database's, which decides. */
const DUE_AGE_MS = 140_000;
const EVERY_MS = 30_000;
let lastAnnounced = 0;

/** This screen asks every few seconds, so a win left up on it (or the event's end) can't go unannounced. */
function announceIfDue(data: unknown) {
  const r = data as ScreenReply;
  const payload = r.status === "paired" ? parseProjectorPayload(r.payload) : null;
  const waiting = r.status === "ended" || (payload?.view === "raffle" && (payload.data.spin?.age_ms ?? 0) > DUE_AGE_MS);
  if (!waiting || Date.now() - lastAnnounced < EVERY_MS) return;
  lastAnnounced = Date.now();
  after(() => sendDueRaffleWins().catch((e) => console.error("Raffle announcement failed", e)));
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
