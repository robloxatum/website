import { isCronRequest } from "@/lib/cron-auth";
import { isRefreshable, refreshNow } from "@/lib/refresh-cache";

/**
 * The second refresh after a save, when the save's own request can't do it
 * (see lib/refresh-cache.ts). Only the site itself calls this, with
 * CRON_SECRET; anything else gets 401.
 */
export async function POST(request: Request) {
  const answer = (ok: boolean, status: number) => Response.json({ ok }, { status, headers: { "Cache-Control": "no-store" } });
  if (!isCronRequest(request)) return answer(false, 401);
  const body: unknown = await request.json().catch(() => null);
  if (!isRefreshable(body)) return answer(false, 400);
  refreshNow(body);
  return answer(true, 200);
}
