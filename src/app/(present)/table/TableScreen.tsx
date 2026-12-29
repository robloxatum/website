"use client";

import { useSearchParams } from "next/navigation";
import { useSyncExternalStore } from "react";
import { useCheckinQr, useWakeLock } from "@/components/present/checkin-live";
import { ProjectorShell } from "@/components/present/ProjectorShell";
import { joinUrl, sanitizeLabel } from "@/lib/flyer-links";

const never = () => () => {};

export function TableScreen({ base }: { base: string | null }) {
  useWakeLock();
  const label = sanitizeLabel(useSearchParams().get("src") ?? "");
  // The site's public address, or this one's (known in the browser only).
  const origin = useSyncExternalStore(never, () => window.location.origin, () => null);
  const site = base || origin;
  return (
    <ProjectorShell exitHref="/">
      {site && <Screen url={joinUrl(site, label)} address={`${site.replace(/^https?:\/\//, "").replace(/\/$/, "")}/join`} label={label} />}
    </ProjectorShell>
  );
}

/** `address`: what to type, without the label; it's shown too, so typing it counts for this table. */
function Screen({ url, address, label }: { url: string; address: string; label: string }) {
  const qr = useCheckinQr(url);
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 pt-4 landscape:flex-row landscape:gap-[6vw]">
      <div className="text-center landscape:max-w-[42vw] landscape:text-left">
        <h1 className="font-display text-[clamp(2.25rem,min(9vw,11vh),7rem)] leading-[1.02] font-extrabold text-fg">
          Join{" "}
          <span className="text-maize">
            Roblox <span className="whitespace-nowrap">at UM</span>
          </span>
        </h1>
        <p className="mt-[1.5vh] text-[clamp(1.125rem,min(4vw,4.2vh),2.5rem)] font-semibold text-fg">Scan to sign up</p>
        <p className="mt-1 text-[clamp(0.95rem,min(3.2vw,2.8vh),1.5rem)] break-words text-fg-2">
          Use your umich.edu account, or go to <span className="font-semibold text-fg" data-testid="address">
            {/* Breaks before the label, and inside it only if it's too long for a line. */}
            <span className="inline-block max-w-full">{address}</span>
            {label && <span className="inline-block max-w-full">?src={label}</span>}
          </span>
        </p>
        <p className="mt-[2vh] hidden text-sm text-fg-3 sm:block">
          An independent student organization, not affiliated with or endorsed by Roblox Corporation.
        </p>
      </div>
      {/* As big as fits: the code is what people at the back need to see. */}
      <div className="size-[min(88vw,52dvh)] shrink-0 overflow-hidden rounded-3xl bg-white p-[1.2vh] landscape:size-[min(46vw,76dvh)]">
        {/* eslint-disable-next-line @next/next/no-img-element -- a data: URL drawn here */}
        {qr && <img src={qr} alt={`QR code to join: ${address}`} data-link={url} className="size-full" />}
      </div>
    </div>
  );
}
