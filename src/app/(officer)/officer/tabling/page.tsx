import type { Metadata } from "next";
import { headers } from "next/headers";
import { Suspense } from "react";
import { OfficersOnly } from "@/components/OfficersOnly";
import { Alert } from "@/components/ui/Alert";
import { PageHeader, Skeleton } from "@/components/ui/Primitives";
import { getOfficer } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import type { TablingSession } from "@/lib/tabling";
import { Tabling } from "./Tabling";

export const metadata: Metadata = { title: "Tabling" };

export default function TablingPage() {
  return (
    <div>
      <PageHeader
        label="Officer portal"
        title="Tabling"
        description="For a table at Festifall and the like: a big QR code to join on a laptop, and the live count of sign-ups here, for officers only."
      />
      <Suspense fallback={<Skeleton className="h-96" />}>
        <Sessions />
      </Suspense>
    </div>
  );
}

async function Sessions() {
  if (!(await getOfficer("/officer/tabling"))) return <OfficersOnly />;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("tabling_sessions");
  if (error) {
    console.error("Failed to load tabling sessions", error.message);
    return (
      <Alert tone="error" title="Couldn’t load the sessions">
        Reload the page to try again.
      </Alert>
    );
  }
  const host = (await headers()).get("host");
  return <Tabling initial={data as TablingSession[]} base={process.env.NEXT_PUBLIC_SITE_URL || `https://${host}`} />;
}
