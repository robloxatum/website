"use client";

import { Maximize, X } from "lucide-react";
import Link from "next/link";
import { Wordmark } from "@/components/Logo";
import { button } from "@/components/ui/styles";

/**
 * A full-screen projector view (raffle wheel, live-question answers) that is
 * exactly one screen tall on every device: 100dvh, padded clear of the notch,
 * home bar and rounded corners (safe areas; the installed app draws under the
 * status bar). The top bar with Exit never scrolls away. `children` fill the
 * rest (a flex column with a definite height): size things to it, and scroll
 * inside it if something can't shrink.
 */
export function ProjectorShell({ exitHref, children }: { exitHref: string; children: React.ReactNode }) {
  return (
    <div className="relative flex h-dvh flex-col overflow-hidden bg-bg pt-[max(var(--pad),env(safe-area-inset-top))] pr-[max(var(--pad),env(safe-area-inset-right))] pb-[max(var(--pad),env(safe-area-inset-bottom))] pl-[max(var(--pad),env(safe-area-inset-left))] [--pad:0.75rem] sm:[--pad:2rem]">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,#123a5f_0%,transparent_60%)]" />
      <div className="relative z-10 flex shrink-0 items-center justify-between gap-3">
        <Wordmark tone="white" className="h-7 w-auto sm:h-11" />
        <div className="flex gap-2">
          {/* Projectors and laptops only: no room (or use) for it on a phone. */}
          <span className="hidden sm:contents">
            <button
              type="button"
              className={button({ variant: "secondary", size: "sm" })}
              onClick={() =>
                document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()
              }
            >
              <Maximize aria-hidden="true" />
              Fullscreen
            </button>
          </span>
          <Link href={exitHref} className={button({ variant: "secondary", size: "sm" })}>
            <X aria-hidden="true" />
            Exit
          </Link>
        </div>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
