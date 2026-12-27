"use client";

import { CalendarX2, Eye, EyeOff, Lock, LockOpen } from "lucide-react";
import { useCallback } from "react";
import { useCheckinLive, useRotatingCode, useWakeLock } from "@/components/present/checkin-live";
import { CheckinBoard } from "@/components/present/CheckinBoard";
import { useHideCount, useKeyShortcut, writeHideCount } from "@/components/present/hide-count";
import { ProjectorShell } from "@/components/present/ProjectorShell";
import { button } from "@/components/ui/styles";
import { useGameServers } from "@/lib/use-game-servers";
import type { CheckinFlags } from "@/app/(officer)/officer/actions";
import { offText, statusText, useCheckinFlags } from "@/app/(officer)/officer/_components/CheckinControls";

export function PresentClient({
  eventId,
  title,
  startsAt,
  capacity,
  code: initialCode,
  checkinUrl: initialUrl,
  initialCount,
  initialFlags,
}: {
  eventId: string;
  title: string;
  startsAt: string;
  capacity: number | null;
  code: string;
  checkinUrl: string;
  initialCount: number;
  initialFlags: CheckinFlags;
}) {
  const { flags, setFlags, isOpen, ended, pending, error, toggle } = useCheckinFlags(eventId, initialFlags, startsAt);
  const { count, bump } = useCheckinLive(eventId, initialCount, setFlags);
  const code = useRotatingCode(eventId, initialCode) ?? initialCode;
  // Only HOW MANY game servers are up: this screen is projected, so the links
  // themselves are never loaded or shown here.
  const game = useGameServers(eventId, startsAt, flags.ends_at, false);
  const countHidden = useHideCount();
  // H toggles the count.
  useKeyShortcut("h", useCallback(() => writeHideCount(!countHidden), [countHidden]));
  useWakeLock();

  const toggleLabel = pending ? "Saving…" : isOpen ? "Close check-in" : ended ? "Reopen check-in" : "Open check-in";

  // Cancelled or archived (maybe just now, by another officer): no code, QR or buttons that can't work.
  const off = offText(flags.state);
  if (off) {
    return (
      <ProjectorShell exitHref={`/officer/events/${eventId}`} actions={null}>
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 text-center sm:gap-8" role="status">
          <CalendarX2 aria-hidden="true" className="size-16 text-maize sm:size-28" />
          <h1 className="text-3xl leading-tight text-fg sm:text-7xl">{off}</h1>
          <p className="text-lg text-fg-2 sm:text-3xl">{title}: check-in is closed.</p>
        </div>
      </ProjectorShell>
    );
  }

  return (
    <ProjectorShell
      exitHref={`/officer/events/${eventId}`}
      actions={
        // Officers' buttons live up here, off the part the room reads. Phones: icons only (the labels stay for screen readers).
        <>
          <button
            type="button"
            onClick={toggle}
            disabled={pending}
            title={toggleLabel}
            className={button({ variant: isOpen ? "secondary" : "primary", size: "sm", className: "max-sm:w-11 max-sm:px-0" })}
          >
            {isOpen ? <Lock aria-hidden="true" /> : <LockOpen aria-hidden="true" />}
            <span className="max-sm:sr-only">{toggleLabel}</span>
          </button>
          <button
            type="button"
            onClick={() => writeHideCount(!countHidden)}
            aria-keyshortcuts="h"
            title={`${countHidden ? "Show" : "Hide"} count (H)`}
            className={button({ variant: "secondary", size: "sm", className: "max-sm:w-11 max-sm:px-0" })}
          >
            {countHidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
            <span className="max-sm:sr-only">{countHidden ? "Show count" : "Hide count"}</span>
          </button>
        </>
      }
    >
      <h1 className="mt-2 shrink-0 text-center text-2xl leading-tight text-fg sm:mt-4 sm:text-5xl">{title}</h1>
      {error && <p role="alert" className="mt-2 shrink-0 text-center font-semibold text-bad">{error}</p>}

      <CheckinBoard
        code={code}
        checkinUrl={initialUrl}
        isOpen={isOpen}
        status={statusText(flags, isOpen, ended)}
        count={countHidden ? null : count}
        bump={bump}
        capacity={capacity}
        game={game.status === "ended" ? null : { up: game.status === "live" ? game.servers.length : 0 }}
      />
    </ProjectorShell>
  );
}
