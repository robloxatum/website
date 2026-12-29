import { CircleCheckBig, Gamepad2, QrCode } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui/Primitives";
import { button, card, container } from "@/components/ui/styles";
import { requireMember } from "@/lib/auth";
import { isUuid } from "@/lib/events";
import { callName } from "@/lib/names";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Checked in", robots: { index: false } };

/** Where the plain check-in form lands. It only says "checked in" if the database does. Nothing here needs scripts. */
export default function DonePage({ searchParams }: PageProps<"/checkin/done">) {
  return (
    <div className={`${container} max-w-md! pt-10`}>
      <Suspense fallback={<Skeleton className="h-80" />}>
        <Done searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Done({ searchParams }: { searchParams: PageProps<"/checkin/done">["searchParams"] }) {
  const id = String((await searchParams).event ?? "");
  if (!isUuid(id)) redirect("/checkin");
  const profile = await requireMember(`/checkin/done?event=${id}`);
  const { data, error } = await (await createClient())
    .from("attendance")
    .select("events!inner(title)")
    .eq("user_id", profile.id)
    .eq("event_id", id)
    .maybeSingle<{ events: { title: string } }>();
  if (!error && !data) redirect("/checkin");
  return (
    <div className={`${card} space-y-5 p-6 text-center`}>
      {data ? (
        <div role="status" className="space-y-5">
          <CircleCheckBig aria-hidden="true" className="mx-auto size-16 text-ok" />
          <h1 className="text-4xl text-fg">You&apos;re checked in!</h1>
          <p className="text-lg break-words text-fg-2">
            {data.events.title}. Have fun, {callName(profile)}!
          </p>
        </div>
      ) : (
        <>
          <h1 className="text-3xl text-fg">Couldn&apos;t confirm it</h1>
          <p className="text-lg text-fg-2">Reload this page. If it doesn&apos;t help, check in again: it only counts once.</p>
        </>
      )}
      <Link href="/play" className={button({ size: "lg", full: true })}>
        <Gamepad2 aria-hidden="true" />
        Go to Play
      </Link>
      {!data && (
        <Link href="/checkin" className={button({ variant: "secondary", full: true })}>
          <QrCode aria-hidden="true" />
          Check in again
        </Link>
      )}
    </div>
  );
}
