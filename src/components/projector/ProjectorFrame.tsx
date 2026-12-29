"use client";

import { Maximize, VolumeX } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { setSoundEnabled, preloadSounds, unlockSound } from "@/app/(present)/officer/events/[id]/raffle/[wheelId]/epicSound";
import { Wordmark } from "@/components/Logo";
import { useWakeLock } from "@/components/present/checkin-live";
import { button } from "@/components/ui/styles";

const IDLE_MS = 2500;

/**
 * A projector's whole screen. Nothing on it but the view: the first click goes
 * full screen (and lets the raffle's sounds play), and moving the mouse shows
 * a small Exit (and Full screen, when it isn't) for a moment. `corner`: stays
 * in the top right (the timer). `rings`: a sound is coming, so until someone
 * has clicked (again after a reload: browsers insist) it says to.
 */
export function ProjectorFrame({ exitHref, corner, rings = false, children }: { exitHref?: string; corner?: React.ReactNode; rings?: boolean; children: React.ReactNode }) {
  const [active, setActive] = useState(true);
  const [full, setFull] = useState(false);
  const [clicked, setClicked] = useState(false);
  useWakeLock();

  useEffect(() => {
    let t = setTimeout(() => setActive(false), IDLE_MS * 2);
    const wake = () => {
      setActive(true);
      clearTimeout(t);
      t = setTimeout(() => setActive(false), IDLE_MS);
    };
    const onFull = () => setFull(!!document.fullscreenElement);
    window.addEventListener("pointermove", wake);
    window.addEventListener("keydown", wake);
    document.addEventListener("fullscreenchange", onFull);
    return () => {
      clearTimeout(t);
      window.removeEventListener("pointermove", wake);
      window.removeEventListener("keydown", wake);
      document.removeEventListener("fullscreenchange", onFull);
    };
  }, []);

  function goFull() {
    // Browsers only allow both from a click.
    setClicked(true);
    setSoundEnabled(true);
    unlockSound();
    void preloadSounds();
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  }

  return (
    <div
      onClick={goFull}
      className={`relative flex h-dvh flex-col overflow-hidden bg-bg pt-[max(var(--pad),env(safe-area-inset-top))] pr-[max(var(--pad),env(safe-area-inset-right))] pb-[max(var(--pad),env(safe-area-inset-bottom))] pl-[max(var(--pad),env(safe-area-inset-left))] [--pad:0.75rem] sm:[--pad:2rem] ${active ? "" : "cursor-none"}`}
    >
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,#123a5f_0%,transparent_60%)]" />
      <div className="relative flex min-h-9 shrink-0 items-center justify-between gap-3">
        <Wordmark tone="white" className="h-7 w-auto min-w-0 object-contain object-left sm:h-11" />
        <div className="flex shrink-0 items-center gap-2 sm:gap-4">
          {/* Still reached with Tab when it's faded. */}
          <div className={`flex shrink-0 gap-2 transition-opacity focus-within:opacity-100 ${active ? "" : "opacity-0"}`} data-testid="projector-tools">
            {!full && (
              <button type="button" className={button({ variant: "secondary", size: "sm" })}>
                <Maximize aria-hidden="true" />
                Full screen
              </button>
            )}
            {exitHref && (
              <Link
                href={exitHref}
                onClick={(e) => {
                  e.stopPropagation();
                  if (document.fullscreenElement) void document.exitFullscreen();
                }}
                className={button({ variant: "secondary", size: "sm" })}
              >
                Exit
              </Link>
            )}
          </div>
          {rings && !clicked && (
            <p className="flex items-center gap-2 text-2xl font-semibold text-maize max-sm:hidden">
              <VolumeX aria-hidden="true" className="size-7 shrink-0" />
              Click for sound
            </p>
          )}
          {corner}
        </div>
      </div>
      {children}
    </div>
  );
}
