"use client";

import { CalendarX2, Eye, EyeOff, Lock, LockOpen } from "lucide-react";
import { useCallback } from "react";
import { checkinHost, checkinUrlWith, useCheckinLive, useCheckinQr, useRotatingCode, useWakeLock } from "@/components/present/checkin-live";
import { CodeTiles } from "@/components/present/CodeTiles";
import { useHideCount, useKeyShortcut, writeHideCount } from "@/components/present/hide-count";
import { ProjectorShell } from "@/components/present/ProjectorShell";
import { ProgressBar } from "@/components/ui/Primitives";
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
  const { flags, setFlags, isOpen, ended, pending, error, toggle } = useCheckinFlags(eventId, initialFlags);
  const { count, bump } = useCheckinLive(eventId, initialCount, setFlags);
  const code = useRotatingCode(eventId, initialCode) ?? initialCode;
  const checkinUrl = checkinUrlWith(initialUrl, code);
  const qr = useCheckinQr(checkinUrl);
  // Only HOW MANY game servers are up: this screen is projected, so the links
  // themselves are never loaded or shown here.
  const game = useGameServers(eventId, startsAt, flags.ends_at, false);
  const countHidden = useHideCount();
  // H toggles the count.
  useKeyShortcut("h", useCallback(() => writeHideCount(!countHidden), [countHidden]));
  useWakeLock();

  const host = checkinHost(checkinUrl);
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

      {/* The QR takes whatever is left (phones: above the code and count;
          wide screens: beside them), sized to the smaller side. If it's all
          too tall, this area scrolls (the top bar with Exit doesn't). Wide screens: the code and count scale with
          the height (cqh), up to their full projector size. */}
      <div className="mt-3 flex min-h-0 flex-1 flex-col items-center gap-4 overflow-y-auto sm:mt-6 lg:flex-row lg:gap-12 lg:[container-type:size]">
        <div className="flex min-h-40 w-full flex-1 items-center justify-center [container-type:size] lg:h-full">
          <div className="relative size-[min(100cqw,100cqh,640px)]">
            <div className={`size-full rounded-3xl bg-white p-[4%] shadow-[0_30px_80px_-30px_rgb(0_0_0/0.8)] transition-opacity duration-300 ${isOpen ? "" : "opacity-15"}`}>
              {/* eslint-disable-next-line @next/next/no-img-element -- local data: URL */}
              {qr && <img src={qr} alt={`QR code for ${checkinUrl}`} className="size-full [image-rendering:pixelated]" />}
            </div>
            {!isOpen && (
              <div className="absolute inset-0 grid place-items-center">
                <p className="flex items-center gap-2 rounded-2xl bg-maize px-4 py-3 font-display text-xl font-extrabold text-navy sm:gap-3 sm:px-6 sm:py-4 sm:text-4xl">
                  <Lock aria-hidden="true" className="size-6 sm:size-8" />
                  Check-in closed
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Code + count */}
        <div className="flex w-full shrink-0 flex-col items-center gap-3 text-center sm:gap-6 lg:w-auto lg:flex-1 lg:gap-[min(1.5rem,2.5cqh)] lg:self-center">
          <div>
            <p className="text-xs font-semibold tracking-[0.2em] text-fg-2 uppercase sm:text-2xl lg:text-[min(1.5rem,3.2cqh)]">Scan, or go to</p>
            <p className="font-display text-lg font-bold break-all text-fg sm:text-4xl lg:text-[min(2.25rem,5cqh)]">{host}</p>
            <p className="text-xs font-semibold tracking-[0.2em] text-fg-2 uppercase sm:mt-2 sm:text-2xl lg:mt-1 lg:text-[min(1.5rem,3.2cqh)]">and enter</p>
          </div>
          <CodeTiles
            code={code}
            className="gap-2 sm:gap-3"
            tileClassName="size-12 rounded-xl text-4xl shadow-[0_6px_0_0_#8a6f05] sm:size-24 sm:rounded-2xl sm:text-7xl sm:shadow-[0_8px_0_0_#8a6f05] lg:size-[min(8rem,13cqh)] lg:text-[min(6rem,10cqh)]"
          />
          {isOpen && <p className="text-xs text-fg-2 sm:text-lg lg:text-[min(1.125rem,2.6cqh)]">The code changes every minute.</p>}

          {/* Hidden: gone from the page (the column re-centers), not just invisible. */}
          {!countHidden && (
            <div className="w-full max-w-md">
              <div className="flex items-baseline justify-center gap-2 sm:block">
                <p key={bump} className="animate-pop font-display text-5xl leading-none font-extrabold text-maize sm:text-9xl lg:text-[min(8rem,15cqh)]" aria-live="polite">
                  {count}
                </p>
                <p className="text-base font-semibold tracking-[0.15em] text-fg uppercase sm:mt-1 sm:text-2xl lg:text-[min(1.5rem,3.5cqh)]">
                  {capacity ? `of ${capacity} checked in` : "checked in"}
                </p>
              </div>
              {capacity ? (
                <div className="mt-2 sm:mt-4">
                  <ProgressBar value={Math.min(count, capacity)} max={capacity} label={`${count} of ${capacity} checked in`} />
                </div>
              ) : null}
            </div>
          )}

          <p
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-semibold ${
              isOpen ? "border-ok/50 bg-ok/10 text-ok" : "border-line bg-bg-2 text-fg-2"
            }`}
          >
            {statusText(flags, isOpen, ended)}
          </p>

          {/* Where the game links are, and how many are up: never the links. Hidden once the event is over. */}
          {game.status !== "ended" && (
            <div className="w-full max-w-md space-y-1 border-t border-line/60 pt-3 sm:pt-6 lg:pt-[min(1.5rem,2.5cqh)]">
              <p className="font-display text-base font-bold text-fg sm:text-2xl lg:text-[min(1.5rem,3.5cqh)]">
                On your laptop: <span className="text-maize">{host.replace(/\/checkin$/, "")}/play</span>
              </p>
              {game.status === "live" && (
                <p className="text-sm font-semibold text-ok sm:text-lg lg:text-[min(1.125rem,2.6cqh)]">
                  {game.servers.length === 1 ? "The game link is up" : `${game.servers.length} game servers are up`}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </ProjectorShell>
  );
}
