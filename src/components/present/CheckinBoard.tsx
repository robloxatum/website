"use client";

import { Lock } from "lucide-react";
import { ProgressBar } from "@/components/ui/Primitives";
import { checkinHost, checkinUrlWith, useCheckinQr } from "./checkin-live";
import { CodeTiles } from "./CodeTiles";

/** The big check-in QR, code and count, for the Present page and the projector window. */
export function CheckinBoard({ code, checkinUrl: baseUrl, isOpen, status, count, bump = 0, capacity, game }: {
  code: string;
  checkinUrl: string;
  isOpen: boolean;
  /** The small line at the bottom: "Check-in is open". */
  status: string;
  /** Null: hidden. */
  count: number | null;
  /** Goes up with each new check-in, for a pop. */
  bump?: number;
  capacity: number | null;
  /** How many game links are up (null: say nothing about the game). */
  game: { up: number } | null;
}) {
  const checkinUrl = checkinUrlWith(baseUrl, code);
  const qr = useCheckinQr(checkinUrl);
  const host = checkinHost(baseUrl);
  return (
    <>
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
          {count !== null && (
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
            {status}
          </p>

          {/* Where the game links are, and how many are up: never the links. Hidden once the event is over. */}
          {game && (
            <div className="w-full max-w-md space-y-1 border-t border-line/60 pt-3 sm:pt-6 lg:pt-[min(1.5rem,2.5cqh)]">
              <p className="font-display text-base font-bold text-fg sm:text-2xl lg:text-[min(1.5rem,3.5cqh)]">
                On your laptop: <span className="text-maize">{host.replace(/\/checkin$/, "")}/play</span>
              </p>
              {game.up > 0 && (
                <p className="text-sm font-semibold text-ok sm:text-lg lg:text-[min(1.125rem,2.6cqh)]">
                  {game.up === 1 ? "The game link is up" : `${game.up} game servers are up`}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
