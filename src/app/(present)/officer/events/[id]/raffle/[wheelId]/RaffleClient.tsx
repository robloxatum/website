"use client";

import { Maximize, RotateCw, Sparkles, UserX, Users, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { Wordmark } from "@/components/Logo";
import { button } from "@/components/ui/styles";
import { reelStrip, wheelTarget, WHEEL_MAX_SLICES, type DrawResult, type Entrant } from "@/lib/raffle";
import { createClient } from "@/lib/supabase/client";
import { drawRaffleWinner, revealRaffleWinner, skipAndRedraw, type DrawResponse } from "@/app/(officer)/officer/actions";

const SPIN_MS = 6000;
const REEL_MS = 5000;
const POLL_MS = 10_000;

type Phase = "idle" | "spinning" | "result";

/** prefers-reduced-motion, kept up to date. */
function useReducedMotion() {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    () => false,
  );
}

/**
 * The projector view for one raffle wheel. The server draws every winner
 * (drawRaffleWinner / skipAndRedraw); this only animates to the result it's
 * given. Names are "First L."; the full name shows only when an officer clicks
 * the winner's name.
 */
export function RaffleClient({
  eventId,
  wheelId,
  wheelName,
  eventTitle,
  initialEntrants,
}: {
  eventId: string;
  wheelId: string;
  wheelName: string;
  eventTitle: string;
  initialEntrants: Entrant[];
}) {
  const reduced = useReducedMotion();
  const [entrants, setEntrants] = useState(initialEntrants);
  const [phase, setPhase] = useState<Phase>("idle");
  // Who was on the wheel for the current draw (what's drawn while not idle).
  const [pool, setPool] = useState<Entrant[]>([]);
  const [draw, setDraw] = useState<DrawResult | null>(null);
  // Members marked "not here" since the last fresh spin: left out of redraws.
  const [exclude, setExclude] = useState<string[]>([]);
  const [fullName, setFullName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rotation, setRotation] = useState(0);
  const [strip, setStrip] = useState<{ items: string[]; winnerAt: number } | null>(null);
  const [spinKey, setSpinKey] = useState(0);
  const finished = useRef(0);
  const [pending, start] = useTransition();
  const [revealing, startReveal] = useTransition();

  const refreshEntrants = useCallback(async () => {
    const { data } = await createClient().rpc("raffle_entrants", { p_wheel_id: wheelId });
    if (Array.isArray(data)) setEntrants(data as Entrant[]);
  }, [wheelId]);

  // New check-ins show up on the wheel while it's not spinning.
  useEffect(() => {
    if (phase === "spinning") return;
    const t = setInterval(() => void refreshEntrants(), POLL_MS);
    return () => clearInterval(t);
  }, [phase, refreshEntrants]);

  // Closing the view (Exit, another page, or the tab): wins that still stand
  // get their "You won" push. keepalive: the request finishes as the tab closes.
  useEffect(() => {
    const close = () =>
      void fetch(`/officer/events/${eventId}/raffle/${wheelId}/close`, {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }).catch(() => {});
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      close();
    };
  }, [eventId, wheelId]);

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

  const finish = useCallback(
    (key: number) => {
      if (finished.current >= key) return;
      finished.current = key;
      setPhase("result");
      void refreshEntrants();
    },
    [refreshEntrants],
  );

  const shown = phase === "idle" ? entrants : pool;
  const asReel = shown.length > WHEEL_MAX_SLICES;

  function run(action: () => Promise<DrawResponse>, nextExclude: string[], isRedraw: boolean) {
    setError(null);
    start(async () => {
      const res = await action();
      if (!res.draw || !res.pool) {
        setError(res.error ?? "Couldn't draw a winner. Please try again.");
        if (isRedraw) {
          // The skip may have gone through: start over from a fresh spin.
          setDraw(null);
          setPhase("idle");
          setExclude([]);
        }
        void refreshEntrants();
        return;
      }
      const { draw: won, pool: drawn } = res;
      const index = Math.max(0, drawn.findIndex((e) => e.user_id === won.user_id));
      const key = spinKey + 1;
      const jitter = Math.random() - 0.5;
      setExclude(nextExclude);
      setPool(drawn);
      setDraw(won);
      setFullName(null);
      setSpinKey(key);
      if (drawn.length > WHEEL_MAX_SLICES) {
        setStrip(reelStrip(drawn.map((e) => e.name), won.name));
      } else {
        setRotation((r) => wheelTarget(r, index, drawn.length, reduced ? 0 : 6, jitter));
      }
      if (reduced) {
        finish(key);
      } else {
        setPhase("spinning");
        // In case the animation's end event never comes (e.g. a hidden tab).
        setTimeout(() => finish(key), (drawn.length > WHEEL_MAX_SLICES ? REEL_MS : SPIN_MS) + 600);
      }
    });
  }

  const spin = () => run(() => drawRaffleWinner(wheelId, []), [], false);
  const redraw = () => {
    if (!draw) return;
    const next = [...exclude, draw.user_id];
    run(() => skipAndRedraw(wheelId, draw.draw_id, next), next, true);
  };
  const reveal = () => {
    if (!draw || fullName) return;
    const id = draw.draw_id;
    startReveal(async () => {
      const res = await revealRaffleWinner(id);
      if (res.name) setFullName(res.name);
      else setError(res.error ?? "Couldn't load the name.");
    });
  };

  const busy = pending || phase === "spinning";

  return (
    <div className="relative flex min-h-dvh flex-col overflow-hidden bg-bg p-4 sm:p-8">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,#123a5f_0%,transparent_60%)]" />
      <div className="relative flex items-center justify-between gap-3">
        <Wordmark tone="white" className="h-8 w-auto sm:h-11" />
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
          <Link href={`/officer/events/${eventId}`} className={button({ variant: "secondary", size: "sm" })}>
            <X aria-hidden="true" />
            Exit
          </Link>
        </div>
      </div>

      <div className="relative mt-4 text-center">
        <h1 className="text-3xl leading-tight break-words text-maize sm:text-5xl">{wheelName}</h1>
        {eventTitle && <p className="mt-1 text-lg text-fg-2 sm:text-2xl">{eventTitle}</p>}
        <p className="mt-2 inline-flex items-center gap-2 text-base font-semibold text-fg sm:text-xl">
          <Users aria-hidden="true" className="size-5 text-maize" />
          <span data-testid="entrant-count">{entrants.length}</span> in the draw
        </p>
      </div>

      <div className="relative mt-6 flex flex-1 flex-col items-center justify-center gap-6 lg:flex-row lg:gap-12">
        <div className="flex justify-center">
          {asReel ? (
            <Reel
              key={spinKey}
              names={shown.map((e) => e.name)}
              strip={phase === "idle" ? null : strip}
              animate={phase === "spinning" && !reduced}
              onDone={() => finish(spinKey)}
            />
          ) : (
            <Wheel
              entrants={shown}
              rotation={rotation}
              animate={!reduced}
              onDone={() => finish(spinKey)}
            />
          )}
        </div>

        <div className="flex w-full max-w-xl flex-col items-center gap-5 text-center">
          <div aria-live="polite" className="w-full">
            {phase === "result" && draw && (
              <div className="animate-pop rounded-3xl border border-maize/50 bg-maize/10 px-6 py-6 sm:py-8">
                <p className="flex items-center justify-center gap-2 text-lg font-semibold tracking-[0.2em] text-fg-2 uppercase sm:text-2xl">
                  <Sparkles aria-hidden="true" className="size-6 text-maize" />
                  Winner
                </p>
                <button
                  type="button"
                  onClick={reveal}
                  disabled={revealing}
                  aria-describedby="reveal-hint"
                  className="mt-2 rounded-xl px-3 font-display text-5xl leading-tight font-extrabold break-words text-maize hover:bg-white/5 sm:text-7xl"
                >
                  {draw.name}
                </button>
                {fullName ? (
                  <p className="mt-2 text-2xl font-semibold break-words text-fg sm:text-4xl" data-testid="full-name">
                    {fullName}
                  </p>
                ) : (
                  <p id="reveal-hint" className="mt-2 text-sm text-fg-3">
                    {revealing ? "Loading…" : "Click the name to show their full name"}
                  </p>
                )}
              </div>
            )}
            {phase === "spinning" && <p className="font-display text-3xl font-bold text-fg sm:text-4xl">Spinning…</p>}
          </div>

          {phase === "result" && draw ? (
            <div className="flex flex-wrap justify-center gap-3">
              <button type="button" onClick={spin} disabled={busy || entrants.length === 0} className={button({ size: "lg" })}>
                <RotateCw aria-hidden="true" />
                Spin again
              </button>
              <button type="button" onClick={redraw} disabled={busy} className={button({ variant: "secondary", size: "lg" })}>
                <UserX aria-hidden="true" />
                Not here? Draw again
              </button>
            </div>
          ) : (
            phase === "idle" && (
              <button
                type="button"
                onClick={spin}
                disabled={busy || entrants.length === 0}
                className={button({ size: "lg", className: "min-w-48 text-xl" })}
              >
                <RotateCw aria-hidden="true" />
                {pending ? "Drawing…" : "Spin"}
              </button>
            )
          )}
          {phase === "idle" && entrants.length === 0 && (
            <p className="text-lg text-fg-2">Nobody to draw yet. Members who check in to this event show up here.</p>
          )}
          {error && (
            <p role="alert" className="text-lg font-semibold text-bad">
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

const SLICE_COLORS = [
  { fill: "#f0c413", text: "#081f40" },
  { fill: "#163956", text: "#f5f7fa" },
  { fill: "#2b6a9e", text: "#f5f7fa" },
  { fill: "#0b2a4a", text: "#f0c413" },
];

function sliceColor(i: number, count: number) {
  // Never the same color next to itself where the circle closes.
  if (count > 1 && i === count - 1 && i % SLICE_COLORS.length === 0) return SLICE_COLORS[2];
  return SLICE_COLORS[i % SLICE_COLORS.length];
}

function short(name: string, max: number) {
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

/** Up to WHEEL_MAX_SLICES names on a wheel, turned to `rotation` degrees (clockwise). */
function Wheel({
  entrants,
  rotation,
  animate,
  onDone,
}: {
  entrants: Entrant[];
  rotation: number;
  animate: boolean;
  onDone: () => void;
}) {
  const n = entrants.length;
  const R = 100;
  const slice = 360 / Math.max(n, 1);
  const fontSize = n <= 6 ? 11 : n <= 12 ? 9 : n <= 20 ? 7 : 5.5;
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const point = (deg: number) => `${(R * Math.cos(rad(deg))).toFixed(3)} ${(R * Math.sin(rad(deg))).toFixed(3)}`;

  return (
    <div className="relative size-[min(60vh,88vw,720px)]">
      {/* Pointer */}
      <svg aria-hidden="true" viewBox="0 0 40 40" className="absolute -top-3 left-1/2 z-10 size-12 -translate-x-1/2 drop-shadow-lg sm:size-16">
        <path d="M4 4 H36 L20 36 Z" fill="#f0c413" stroke="#081f40" strokeWidth="3" strokeLinejoin="round" />
      </svg>
      <svg
        aria-hidden="true"
        viewBox="-104 -104 208 208"
        className="size-full drop-shadow-[0_30px_60px_rgb(0_0_0/0.6)]"
        data-testid="raffle-wheel"
      >
        <circle r="103" fill="#081f40" stroke="#f0c413" strokeWidth="2" />
        <g
          style={{
            transform: `rotate(${rotation}deg)`,
            transition: animate ? `transform ${SPIN_MS}ms cubic-bezier(0.12, 0.7, 0.1, 1)` : "none",
          }}
          onTransitionEnd={(e) => e.propertyName === "transform" && onDone()}
        >
          {n === 0 && <circle r={R} fill="#102c46" />}
          {n === 1 && (
            <>
              <circle r={R} fill={SLICE_COLORS[0].fill} />
              <text textAnchor="middle" dominantBaseline="middle" fontSize="14" fontWeight="800" fill={SLICE_COLORS[0].text} y="-50">
                {short(entrants[0].name, 18)}
              </text>
            </>
          )}
          {n > 1 &&
            entrants.map((e, i) => {
              const a0 = -90 + i * slice;
              const a1 = a0 + slice;
              const mid = a0 + slice / 2;
              const c = sliceColor(i, n);
              return (
                <g key={e.user_id}>
                  <path d={`M0 0 L${point(a0)} A${R} ${R} 0 ${slice > 180 ? 1 : 0} 1 ${point(a1)} Z`} fill={c.fill} />
                  <text
                    transform={`rotate(${mid})`}
                    x={R - 7}
                    textAnchor="end"
                    dominantBaseline="middle"
                    fontSize={fontSize}
                    fontWeight="700"
                    fill={c.text}
                  >
                    {short(e.name, 18)}
                  </text>
                </g>
              );
            })}
        </g>
        <circle r="13" fill="#081f40" stroke="#f0c413" strokeWidth="3" />
        <circle r="4" fill="#f0c413" />
      </svg>
      <p className="sr-only">{n === 0 ? "The wheel is empty." : `${n} names on the wheel.`}</p>
    </div>
  );
}

/**
 * More than WHEEL_MAX_SLICES names: a reel that scrolls fast and slows to stop
 * with the winner in the middle row. Idle, it shows the first few names.
 */
function Reel({
  names,
  strip,
  animate,
  onDone,
}: {
  names: string[];
  strip: { items: string[]; winnerAt: number } | null;
  animate: boolean;
  onDone: () => void;
}) {
  const items = strip?.items ?? names.slice(0, 5);
  // Five rows show; the winner stops in the middle one (row 3).
  const to = strip ? `calc(var(--row) * ${-(strip.winnerAt - 2)})` : "0px";
  return (
    <div
      className="relative h-[calc(var(--row)*5)] w-[min(88vw,640px)] overflow-hidden rounded-3xl border border-line bg-bg-2 [--row:4.5rem] sm:[--row:6rem]"
      data-testid="raffle-reel"
    >
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-[calc(var(--row)*2)] z-10 h-(--row) border-y-4 border-maize bg-maize/10" />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 bg-[linear-gradient(to_bottom,var(--color-bg-2)_0%,transparent_30%,transparent_70%,var(--color-bg-2)_100%)]" />
      <ul
        aria-hidden="true"
        style={
          {
            "--reel-to": to,
            transform: animate ? undefined : `translateY(${to})`,
            animation: animate ? `raffle-reel ${REEL_MS}ms cubic-bezier(0.15, 0.75, 0.1, 1) forwards` : undefined,
          } as React.CSSProperties
        }
        onAnimationEnd={onDone}
      >
        {items.map((name, i) => (
          <li key={i} className="flex h-(--row) items-center justify-center px-4 font-display text-4xl font-extrabold text-fg sm:text-6xl">
            <span className="truncate">{name}</span>
          </li>
        ))}
      </ul>
      <p className="sr-only">{`${names.length} names in the reel.`}</p>
    </div>
  );
}
