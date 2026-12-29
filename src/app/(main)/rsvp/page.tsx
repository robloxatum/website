import { CircleCheck, Hand } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui/Primitives";
import { button, card, container } from "@/components/ui/styles";
import { requireMember } from "@/lib/auth";
import { getPublicEvent, isUuid } from "@/lib/events";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/time";
import { rsvpForm } from "../events/rsvp-action";

export const metadata: Metadata = { title: "RSVP", robots: { index: false } };

const PROBLEMS: Record<string, string> = {
  closed: "RSVP is closed for this event.",
  limit: "Too many changes. Try again in a few minutes.",
  failed: "It didn't go through. Tap the button to try again.",
};

/** Where the plain RSVP form lands: whether they're going, from the database, and a way to change it. Nothing here needs scripts. */
export default function RsvpPage({ searchParams }: PageProps<"/rsvp">) {
  return (
    <div className={`${container} max-w-md! pt-10`}>
      <Suspense fallback={<Skeleton className="h-80" />}>
        <Rsvp searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Rsvp({ searchParams }: { searchParams: PageProps<"/rsvp">["searchParams"] }) {
  const params = await searchParams;
  const id = String(params.event ?? "");
  if (!isUuid(id)) redirect("/events");
  const profile = await requireMember(`/rsvp?event=${id}`);
  const supabase = await createClient();
  const [event, { data, error }] = await Promise.all([
    getPublicEvent(id),
    supabase.from("event_rsvps").select("event_id").eq("event_id", id).eq("user_id", profile.id).maybeSingle(),
  ]);
  if (!event) redirect("/events");
  const going = !!data;
  const problem = PROBLEMS[String(params.problem ?? "")] ?? (error ? "Couldn't load your RSVP. Reload the page." : undefined);
  return (
    <div className={`${card} space-y-5 p-6 text-center`}>
      <h1 className="text-3xl break-words text-fg">{event.title}</h1>
      <p className="text-fg-2">{formatDateTime(event.starts_at)}</p>
      {!error && (
        <p role="status" className={`flex items-center justify-center gap-2 text-lg font-semibold ${going ? "text-ok" : "text-fg-2"}`}>
          {going && <CircleCheck aria-hidden="true" className="size-6 shrink-0" />}
          {going ? "You're going. You're on the list." : "You're not on the list."}
        </p>
      )}
      {problem && (
        <p role="alert" className="font-semibold text-bad">
          {problem}
        </p>
      )}
      <form action={rsvpForm}>
        <input type="hidden" name="event" value={id} />
        <input type="hidden" name="going" value={going ? "no" : "yes"} />
        <button type="submit" className={button({ variant: going ? "secondary" : "primary", size: "lg", full: true })}>
          {!going && <Hand aria-hidden="true" />}
          {going ? "Can't make it" : "I'm going"}
        </button>
      </form>
      <Link href={`/events/${id}`} className={button({ variant: "ghost", full: true })}>
        Back to the event
      </Link>
    </div>
  );
}
