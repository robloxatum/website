"use client";

import { Eye, EyeOff, Lock, LockOpen } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ProjectorShell } from "@/components/present/ProjectorShell";
import { ProgressBar } from "@/components/ui/Primitives";
import { button } from "@/components/ui/styles";
import { createClient } from "@/lib/supabase/client";
import { useGameServers } from "@/lib/use-game-servers";
import { GameServersControl } from "@/app/(officer)/officer/_components/GameServersControl";
import type { CheckinFlags } from "@/app/(officer)/officer/actions";
import { statusText, useCheckinFlags } from "@/app/(officer)/officer/_components/CheckinControls";

// Show/hide the "N checked in" count, remembered on this device. Kept in
// memory too, so the toggle still works where storage is blocked.
const HIDE_COUNT_KEY = "present:hide-count";
const HIDE_COUNT_EVENT = "present-hide-count";
let hideCountFallback = false;

function readHideCount() {
  try {
    return localStorage.getItem(HIDE_COUNT_KEY) === "1";
  } catch {
    return hideCountFallback;
  }
}

function writeHideCount(hidden: boolean) {
  hideCountFallback = hidden;
  try {
    if (hidden) localStorage.setItem(HIDE_COUNT_KEY, "1");
    else localStorage.removeItem(HIDE_COUNT_KEY);
  } catch {}
  window.dispatchEvent(new Event(HIDE_COUNT_EVENT));
}

function subscribeHideCount(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(HIDE_COUNT_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(HIDE_COUNT_EVENT, onChange);
  };
}

export function PresentClient({
  eventId,
  title,
  startsAt,
  capacity,
  code,
  checkinUrl,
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
  const [count, setCount] = useState(initialCount);
  const countRef = useRef(initialCount);
  const [bump, setBump] = useState(0);
  const [qr, setQr] = useState<string | null>(null);
  // Only HOW MANY game servers are up: this screen is projected, so the links
  // themselves are never loaded or shown here.
  const game = useGameServers(eventId, startsAt, flags.ends_at, false);
  // Server/hydration snapshot: hidden, so a hidden count never flashes on screen.
  const countHidden = useSyncExternalStore(subscribeHideCount, readHideCount, () => true);

  // H toggles the count (not while typing, e.g. in the game-server form).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key.toLowerCase() !== "h" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || t.closest("input, textarea, select"))) return;
      e.preventDefault();
      writeHideCount(!readHideCount());
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // QR code that opens /checkin?code=XXXXX on the public site.
  useEffect(() => {
    QRCode.toString(checkinUrl, {
      type: "svg",
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#081f40", light: "#ffffff" },
    }).then((svg) => setQr(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`));
  }, [checkinUrl]);

  // Live count: a database trigger broadcasts the new count on a private
  // channel that only officers can join (covers check-ins AND removals).
  // A slow poll keeps the count and check-in state right if the socket drops.
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;

    function applyCount(c: number) {
      if (cancelled) return;
      if (c > countRef.current) setBump((b) => b + 1);
      countRef.current = c;
      setCount(c);
    }

    async function refetch() {
      const [{ count: c }, { data: row }] = await Promise.all([
        supabase.from("attendance").select("*", { count: "exact", head: true }).eq("event_id", eventId),
        supabase.from("events").select("checkin_open, checkin_reopened, ends_at").eq("id", eventId).single<CheckinFlags>(),
      ]);
      if (typeof c === "number") applyCount(c);
      if (row && !cancelled) setFlags(row);
    }

    const channel = supabase.channel(`attendance:${eventId}`, { config: { private: true } });
    void (async () => {
      // Private channels authorize with the user's JWT.
      await supabase.realtime.setAuth();
      if (cancelled) return;
      channel
        .on("broadcast", { event: "count" }, ({ payload }) => {
          if (typeof payload?.count === "number") applyCount(payload.count);
        })
        .subscribe((status) => {
          // Catch up on anything missed while (re)connecting.
          if (status === "SUBSCRIBED") void refetch();
        });
    })();

    const poll = setInterval(() => void refetch(), 15000);
    return () => {
      cancelled = true;
      clearInterval(poll);
      void supabase.removeChannel(channel);
    };
  }, [eventId, setFlags]);

  // Keep the projector laptop's screen awake.
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    const request = () =>
      navigator.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => {});
    void request();
    const onVisible = () => document.visibilityState === "visible" && void request();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release();
    };
  }, []);

  const host = checkinUrl.replace(/^https?:\/\//, "").replace(/\?code=.*$/, "");

  return (
    <ProjectorShell
      exitHref={`/officer/events/${eventId}`}
      actions={
        // Phones: icon only (the label stays for screen readers).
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
      }
    >
      <h1 className="mt-2 shrink-0 text-center text-2xl leading-tight text-fg sm:mt-4 sm:text-5xl">{title}</h1>

      {/* The QR takes whatever is left (phones: above the code and count;
          wide screens: beside them), sized to the smaller side. If the
          game-server form makes it all too tall, this area scrolls (the top
          bar with Exit doesn't). Wide screens: the code and count scale with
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
          <div className="flex gap-2 sm:gap-3" aria-label={`Code ${code.split("").join(" ")}`}>
            {code.split("").map((ch, i) => (
              <span
                key={i}
                className="grid size-12 place-items-center rounded-xl bg-maize font-display text-4xl font-extrabold text-navy shadow-[0_6px_0_0_#8a6f05] sm:size-24 sm:rounded-2xl sm:text-7xl sm:shadow-[0_8px_0_0_#8a6f05] lg:size-[min(8rem,13cqh)] lg:text-[min(6rem,10cqh)]"
              >
                {ch}
              </span>
            ))}
          </div>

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

          <div className="flex flex-wrap items-center justify-center gap-2 sm:flex-col">
            <p
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-semibold ${
                isOpen ? "border-ok/50 bg-ok/10 text-ok" : "border-line bg-bg-2 text-fg-2"
              }`}
            >
              {statusText(flags, isOpen, ended)}
            </p>
            <button type="button" onClick={toggle} disabled={pending} className={button({ variant: isOpen ? "secondary" : "primary" })}>
              {isOpen ? <Lock aria-hidden="true" /> : <LockOpen aria-hidden="true" />}
              {pending ? "…" : isOpen ? "Close check-in" : ended ? "Reopen check-in" : "Open check-in"}
            </button>
            {error && <p role="alert" className="w-full font-semibold text-bad">{error}</p>}
          </div>

          {/* Game servers: a count only, never the links. Hidden once the event is over. */}
          {game.status !== "ended" && (
            <div className="flex w-full max-w-md flex-col items-center gap-2 border-t border-line/60 pt-3 sm:gap-3 sm:pt-6 lg:pt-[min(1.5rem,2.5cqh)]">
              <p className="font-display text-base font-bold text-fg sm:text-2xl lg:text-[min(1.5rem,3.5cqh)]">
                On your laptop: <span className="text-maize">{host.replace(/\/checkin$/, "")}/play</span>
              </p>
              <GameServersControl
                eventId={eventId}
                onProjector
                summary={game.status === "live" ? { live: game.servers.length, full: game.servers.filter((s) => s.is_full).length } : null}
              />
            </div>
          )}
        </div>
      </div>
    </ProjectorShell>
  );
}
