import { getProfile } from "@/lib/auth";
import { isUuid } from "@/lib/events";
import { isPanel, PANEL_READS } from "@/lib/panel-reads";
import { createClient } from "@/lib/supabase/server";

const headers = { "Cache-Control": "no-store" };

/**
 * One officer panel's data, for a browser that can't reach the database itself
 * (lib/read-panel.ts). Read as the signed-in officer, so RLS still decides.
 */
export async function GET(request: Request, ctx: RouteContext<"/officer/events/[id]/live">) {
  const { id } = await ctx.params;
  const profile = await getProfile();
  if (!profile?.is_officer) return new Response("Officers only", { status: 403, headers });
  const panel = new URL(request.url).searchParams.get("panel");
  if (!isUuid(id) || !isPanel(panel)) return new Response("Not found", { status: 404, headers });
  try {
    return Response.json(await PANEL_READS[panel](await createClient(), id), { headers });
  } catch (e) {
    console.error("Couldn't read a live panel", e instanceof Error ? e.message : e);
    return new Response("Couldn't read that", { status: 503, headers });
  }
}
