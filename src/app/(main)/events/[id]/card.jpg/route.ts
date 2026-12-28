import { drawShareCard } from "@/lib/draw-share-card";
import { eventShareCard } from "@/lib/event-share-card";
import { getPublicEvent } from "@/lib/events";

/** The picture apps show when an event's link is shared: only what the event's public page says. */
export async function GET(request: Request, ctx: RouteContext<"/events/[id]/card.jpg">) {
  const event = await getPublicEvent((await ctx.params).id);
  if (!event) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  const { card, cover } = await eventShareCard(event);
  try {
    const jpg = await drawShareCard(card, cover?.src ?? null, event.id);
    return new Response(new Uint8Array(jpg), {
      headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=300, s-maxage=300" },
    });
  } catch (e) {
    console.error("Share card failed", e instanceof Error ? e.message : e);
    return Response.redirect(new URL("/opengraph-image.jpg", request.url), 307);
  }
}
