import { alertBrowserError, alertsOn } from "@/lib/error-alerts/alert";
import { fromThisSite, readReport } from "@/lib/error-alerts/read-report";

/**
 * A page crashed in a visitor's browser (lib/error-alerts/report-browser.ts).
 * Open to anyone, so: this site's pages only, 4 KB at most, and the database
 * limits how many it takes (5 an hour from one address, 60 in all).
 */
export async function POST(request: Request) {
  const answer = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
  if (!fromThisSite(request.headers)) return answer(403);
  if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) return answer(415);
  if (!alertsOn()) return answer(204);
  const report = await readReport(request).catch(() => null);
  if (report === "too big") return answer(413);
  if (!report) return answer(400);
  // Vercel sets this itself, so a visitor can't make one up.
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
  try {
    return answer((await alertBrowserError(ip, report.message, report.page)) ? 204 : 429);
  } catch (e) {
    console.error("Browser error report failed", e instanceof Error ? e.message : e);
    return answer(204);
  }
}
