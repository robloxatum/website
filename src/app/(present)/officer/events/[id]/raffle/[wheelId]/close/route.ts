import { after } from "next/server";
import { getProfile } from "@/lib/auth";
import { isUuid } from "@/lib/events";
import { claimRaffleWins, sendRaffleWins } from "@/lib/push/send";
import { createClient } from "@/lib/supabase/server";

/**
 * The officer closed the raffle view (Exit, another page, or the tab):
 * the wheel's wins that still stand get their "You won" push now. The page
 * calls this with a keepalive fetch, which finishes even as the tab closes.
 *
 * Same-site JSON only (a JSON body can't come from another site's form, and
 * the Origin must be ours), officers only.
 */
export async function POST(request: Request, { params }: RouteContext<"/officer/events/[id]/raffle/[wheelId]/close">) {
  const noStore = { "Cache-Control": "no-store" };
  const origin = request.headers.get("origin");
  if (origin !== new URL(request.url).origin || !request.headers.get("content-type")?.startsWith("application/json")) {
    return new Response(null, { status: 403, headers: noStore });
  }
  const profile = await getProfile();
  if (!profile?.is_officer) return new Response(null, { status: 403, headers: noStore });
  const { wheelId } = await params;
  if (!isUuid(wheelId)) return new Response(null, { status: 404, headers: noStore });

  // The winner on the screen, in case the projector's own note of it got lost.
  const body: unknown = await request.json().catch(() => null);
  const shown = body && typeof body === "object" && "shown" in body ? body.shown : null;
  if (typeof shown === "string" && isUuid(shown)) {
    await (await createClient()).rpc("mark_raffle_draw_shown", { p_draw_id: shown });
  }

  const wins = await claimRaffleWins(wheelId);
  if (wins.length) after(() => sendRaffleWins(wins).catch((e) => console.error("Raffle push failed", e)));
  return new Response(null, { status: 204, headers: noStore });
}
