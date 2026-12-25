import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { OfficersOnly } from "@/components/OfficersOnly";
import { getOfficer } from "@/lib/auth";
import { isUuid } from "@/lib/events";
import { countSkips, unshownDraw, type Entrant } from "@/lib/raffle";
import { createClient } from "@/lib/supabase/server";
import { RaffleClient } from "./RaffleClient";

export const metadata: Metadata = { title: "Raffle" };

export default function RafflePage({ params }: PageProps<"/officer/events/[id]/raffle/[wheelId]">) {
  return (
    <Suspense fallback={<div className="grid min-h-dvh place-items-center font-display text-2xl font-bold text-maize">Loading…</div>}>
      <Raffle params={params} />
    </Suspense>
  );
}

async function Raffle({ params }: { params: PageProps<"/officer/events/[id]/raffle/[wheelId]">["params"] }) {
  const { id, wheelId } = await params;
  if (!(await getOfficer(`/officer/events/${id}/raffle/${wheelId}`))) {
    return (
      <div className="mx-auto max-w-md p-8">
        <OfficersOnly />
      </div>
    );
  }
  if (!isUuid(id) || !isUuid(wheelId)) notFound();

  const supabase = await createClient();
  const [{ data: wheel }, { data: entrants }, { data: unshown }, { count: skips }] = await Promise.all([
    supabase
      .from("raffle_wheels")
      .select("id, name, event_id, events(title)")
      .eq("id", wheelId)
      .eq("event_id", id)
      .maybeSingle<{ id: string; name: string; event_id: string; events: { title: string } | null }>(),
    supabase.rpc("raffle_entrants", { p_wheel_id: wheelId }),
    unshownDraw(supabase, wheelId),
    countSkips(supabase, wheelId),
  ]);
  if (!wheel) notFound();

  return (
    <RaffleClient
      eventId={id}
      wheelId={wheel.id}
      wheelName={wheel.name}
      eventTitle={wheel.events?.title ?? ""}
      initialSkips={skips ?? 0}
      initialUnshown={unshown?.id ?? null}
      initialEntrants={Array.isArray(entrants) ? (entrants as Entrant[]) : []}
    />
  );
}
