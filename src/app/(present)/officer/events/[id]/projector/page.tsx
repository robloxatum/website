import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { OfficersOnly } from "@/components/OfficersOnly";
import { getOfficer } from "@/lib/auth";
import { isUuid } from "@/lib/events";
import { parseProjectorPayload } from "@/lib/projector";
import { createClient } from "@/lib/supabase/server";
import { ProjectorWindow } from "./ProjectorWindow";

export const metadata: Metadata = { title: "Projector" };

export default function ProjectorPage({ params }: PageProps<"/officer/events/[id]/projector">) {
  return (
    <Suspense fallback={<div className="grid min-h-dvh place-items-center font-display text-2xl font-bold text-maize">Loading…</div>}>
      <Projector params={params} />
    </Suspense>
  );
}

async function Projector({ params }: { params: PageProps<"/officer/events/[id]/projector">["params"] }) {
  const { id } = await params;
  if (!(await getOfficer(`/officer/events/${id}/projector`))) {
    return (
      <div className="mx-auto max-w-md p-8">
        <OfficersOnly />
      </div>
    );
  }
  if (!isUuid(id)) notFound();
  const { data } = await (await createClient()).rpc("projector_view", { p_event_id: id });
  const payload = parseProjectorPayload(data);
  if (!payload) notFound();
  // Prefer the configured public URL so the QR always points at production.
  const base = (process.env.NEXT_PUBLIC_SITE_URL || `https://${(await headers()).get("host")}`).replace(/\/$/, "");
  return <ProjectorWindow eventId={id} initial={payload} checkinUrl={`${base}/checkin`} />;
}
