"use client";

import { Flame, RotateCw, Sparkles, UserX, Users, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { ProjectorShell } from "@/components/present/ProjectorShell";
import { button } from "@/components/ui/styles";
import {
  epicEndingInto,
  epicWheelTo,
  pickEpicEnding,
  sliceAtPointer,
  wheelTarget,
  WHEEL_MAX_SLICES,
  type DrawResult,
  type Entrant,
} from "@/lib/raffle";
import { createClient } from "@/lib/supabase/client";
import { drawRaffleWinner, revealRaffleWinner, skipAndRedraw, type DrawResponse } from "@/app/(officer)/officer/actions";
import { useEpicShow, type EpicPlan } from "./EpicShow";
import { EPIC_KEY, SOUND_KEY, useDevicePref } from "./epicPrefs";
import { setSoundEnabled, unlockSound } from "./epicSound";

const SPIN_MS = 6000;
const POLL_MS = 10_000;
// Epic mode: more turns, for a faster start.
const EPIC_TURNS = 10;

type Phase = "idle" | "spinning" | "result";

/** Before the first spin: the pointer in the middle of the first slice, not on an edge. */
const startRotation = (count: number) => -180 / Math.max(count, 1);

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
  const [fullName, setFullName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rotation, setRotation] = useState(0);
  const [spinKey, setSpinKey] = useState(0);
  const finished = useRef(0);
  const [pending, start] = useTransition();
  const [revealing, startReveal] = useTransition();
  // Epic mode (and its sound): off by default, remembered on this device.
  const [epicOn, setEpicOn] = useDevicePref(EPIC_KEY);
  const [soundOn, setSoundOn] = useDevicePref(SOUND_KEY);
  // The current draw's Epic spin, if it was one.
  const [epicPlan, setEpicPlan] = useState<EpicPlan | null>(null);
  const rotationRef = useRef(rotation);
  const stageRef = useRef<HTMLDivElement>(null);
  const shakeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    rotationRef.current = rotation;
  }, [rotation]);
  useEffect(() => setSoundEnabled(soundOn), [soundOn]);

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

  const epic = useEpicShow({ stageRef, shakeRef, onLand: finish });
  // Start the show once the wheel is on the page, before
  // it's painted. Once per draw: coming Back to this page (Next shows it again
  // from an <Activity>) re-runs this, and must not replay it.
  const played = useRef(0);
  useLayoutEffect(() => {
    if (!epicPlan || played.current === epicPlan.key) return;
    played.current = epicPlan.key;
    epic.play(epicPlan);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epicPlan]);

  const shown = phase === "idle" ? entrants : pool;
  // During an Epic spin the show moves the wheel, not React.
  const manual = !!epicPlan && phase === "spinning";

  function run(action: () => Promise<DrawResponse>, isRedraw: boolean) {
    setError(null);
    // Audio may only start from a click (only if the sound is on).
    unlockSound();
    const epicNow = epicOn;
    start(async () => {
      const res = await action();
      if (!res.draw || !res.pool) {
        setError(res.error ?? "Couldn't draw a winner. Please try again.");
        if (isRedraw) {
          // The skip may have gone through: start over from a fresh spin.
          setDraw(null);
          setPhase("idle");
        }
        void refreshEntrants();
        return;
      }
      const { draw: won, pool: drawn } = res;
      const index = Math.max(0, drawn.findIndex((e) => e.user_id === won.user_id));
      const key = spinKey + 1;
      const jitter = Math.random() - 0.5;
      setPool(drawn);
      setDraw(won);
      setFullName(null);
      setSpinKey(key);
      const n = drawn.length;
      // Where the wheel is now (as drawn).
      const from = spinKey === 0 ? startRotation(n) : rotationRef.current;
      if (epicNow) {
        // Epic: the show lands on the same server winner, then calls finish.
        // How it ends is random (only the animation): it always stops on `to`.
        const ending = pickEpicEnding();
        const to = reduced ? wheelTarget(from, index, n, 0, jitter) : epicWheelTo(from, index, n, EPIC_TURNS, epicEndingInto(ending, n));
        rotationRef.current = to;
        setRotation(to);
        const names = n > WHEEL_MAX_SLICES ? drawn.map((e) => e.name) : [];
        setEpicPlan({ key, reduced, winner: won.name, from, to, slice: 360 / n, ending, names });
        setPhase("spinning");
        return;
      }
      setEpicPlan(null);
      setRotation(wheelTarget(from, index, n, reduced ? 0 : 6, jitter));
      if (reduced) {
        finish(key);
      } else {
        setPhase("spinning");
        // In case the animation's end event never comes (e.g. a hidden tab).
        setTimeout(() => finish(key), SPIN_MS + 600);
      }
    });
  }

  const spin = () => run(() => drawRaffleWinner(wheelId), false);
  // "Not here": the server takes them off this wheel and draws someone else.
  const redraw = () => {
    if (!draw) return;
    run(() => skipAndRedraw(wheelId, draw.draw_id), true);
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

  const busy = pending || phase === "spinning" || epic.active;
  const epicResult = !!epicPlan && phase === "result";

  return (
    <ProjectorShell
      exitHref={`/officer/events/${eventId}`}
      // Exit stops the Epic show and its sound at once (the next page may take a moment).
      onExit={epic.end}
      actions={
        <>
          {epicOn && (
            <button
              type="button"
              aria-pressed={soundOn}
              onClick={() => {
                setSoundEnabled(!soundOn);
                if (!soundOn) unlockSound();
                setSoundOn(!soundOn);
              }}
              className={button({ variant: "secondary", size: "sm" })}
            >
              {soundOn ? <Volume2 aria-hidden="true" /> : <VolumeX aria-hidden="true" />}
              <span className="max-sm:sr-only">Sound</span>
            </button>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={epicOn}
            disabled={busy}
            title={busy ? "Can't change during a spin" : undefined}
            onClick={() => setEpicOn(!epicOn)}
            className={button({ variant: "secondary", size: "sm", className: epicOn ? "border-maize/70 text-maize" : "" })}
          >
            <Flame aria-hidden="true" />
            <span className="max-sm:sr-only">Epic</span>
            <span aria-hidden="true" className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${epicOn ? "bg-maize" : "bg-white/15"}`}>
              <span
                className={`absolute top-0.5 left-0.5 size-4 rounded-full transition-transform ${epicOn ? "translate-x-4 bg-navy" : "bg-fg"}`}
              />
            </span>
          </button>
        </>
      }
    >
      {epic.overlay}
      <div ref={shakeRef} className="flex min-h-0 flex-1 flex-col">
        <div className="mt-2 shrink-0 text-center sm:mt-4">
          <h1 className="text-2xl leading-tight break-words text-maize sm:text-5xl">{wheelName}</h1>
          <p className="mt-1 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-sm text-fg-2 sm:text-2xl">
            {eventTitle && <span>{eventTitle}</span>}
            <span className="inline-flex items-center gap-1.5 font-semibold text-fg">
              <Users aria-hidden="true" className="size-4 text-maize sm:size-6" />
              <span data-testid="entrant-count">{entrants.length}</span> in the draw
            </span>
          </p>
        </div>

        {/* The wheel takes whatever is left (phones: between the title and the
            buttons; wide screens: beside them), sized to the smaller side. */}
        <div className="mt-3 flex min-h-0 flex-1 flex-col items-center gap-3 sm:mt-6 sm:gap-6 lg:flex-row lg:gap-12">
          <div ref={stageRef} className="flex min-h-32 w-full flex-1 items-center justify-center pt-3 [container-type:size] lg:h-full">
            <Wheel
              entrants={shown}
              rotation={spinKey === 0 ? startRotation(shown.length) : rotation}
              animate={!reduced && !epicPlan}
              spinning={phase === "spinning"}
              manual={manual}
              epic={epicOn}
              onDone={() => finish(spinKey)}
            />
          </div>

          <div className="flex w-full max-w-xl shrink-0 flex-col items-center gap-3 text-center sm:gap-5 lg:self-center">
            <div aria-live="polite" className="w-full">
              {phase === "result" && draw && (
                <div
                  className={`animate-pop rounded-3xl border px-4 py-3 sm:px-6 sm:py-8 ${
                    epicResult
                      ? "relative isolate overflow-hidden border-maize bg-maize/15 shadow-[0_0_0_2px_rgb(240_196_19/0.6),0_0_50px_6px_rgb(240_196_19/0.3)]"
                      : "border-maize/50 bg-maize/10"
                  }`}
                  data-testid={epicResult ? "epic-result" : undefined}
                >
                  {epicResult && (
                    // Slow gold rays behind the winner (inside the card: they never change its size).
                    <div
                      aria-hidden="true"
                      className="absolute top-1/2 left-1/2 -z-10 size-[250%] -translate-1/2 animate-[epic-spin_24s_linear_infinite] opacity-50 [background:repeating-conic-gradient(from_0deg,rgb(240_196_19/0.22)_0deg_8deg,transparent_8deg_24deg)]"
                    />
                  )}
                  <p className="flex items-center justify-center gap-2 text-sm font-semibold tracking-[0.2em] text-fg-2 uppercase sm:text-2xl">
                    <Sparkles aria-hidden="true" className="size-4 text-maize sm:size-6" />
                    Winner
                  </p>
                  <button
                    type="button"
                    onClick={reveal}
                    disabled={revealing}
                    aria-describedby="reveal-hint"
                    className="mt-1 rounded-xl px-3 font-display text-4xl leading-tight font-extrabold break-words text-maize hover:bg-white/5 sm:mt-2 sm:text-7xl"
                  >
                    {draw.name}
                  </button>
                  {fullName ? (
                    <p className="mt-1 text-xl font-semibold break-words text-fg sm:mt-2 sm:text-4xl" data-testid="full-name">
                      {fullName}
                    </p>
                  ) : (
                    <p id="reveal-hint" className="mt-1 text-xs text-fg-3 sm:mt-2 sm:text-sm">
                      {revealing ? "Loading…" : "Click the name to show their full name"}
                    </p>
                  )}
                </div>
              )}
              {phase === "spinning" && <p className="font-display text-2xl font-bold text-fg sm:text-4xl">Spinning…</p>}
            </div>

            {phase === "result" && draw ? (
              <div className="flex w-full flex-wrap justify-center gap-2 sm:gap-3">
                <button type="button" onClick={spin} disabled={busy || entrants.length === 0} className={button({ size: "lg", className: "flex-1 sm:flex-none" })}>
                  <RotateCw aria-hidden="true" />
                  Spin again
                </button>
                <button type="button" onClick={redraw} disabled={busy} className={button({ variant: "secondary", size: "lg", className: "flex-1 sm:flex-none" })}>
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
              <p className="text-base text-fg-2 sm:text-lg">Nobody to draw yet. Members who check in to this event show up here.</p>
            )}
            {error && (
              <p role="alert" className="text-base font-semibold text-bad sm:text-lg">
                {error}
              </p>
            )}
          </div>
        </div>
      </div>
    </ProjectorShell>
  );
}

const SLICE_COLORS = [
  { fill: "#f0c413", text: "#081f40" },
  { fill: "#163956", text: "#f5f7fa" },
  { fill: "#2b6a9e", text: "#f5f7fa" },
  { fill: "#0b2a4a", text: "#f0c413" },
];

function sliceColor(i: number, count: number) {
  // Too many to label: the club colors, alternating (and, where the circle
  // closes on an odd count, a third so neighbors still differ).
  if (count > WHEEL_MAX_SLICES) return count % 2 === 1 && i === count - 1 ? SLICE_COLORS[2] : SLICE_COLORS[i % 2];
  // Never the same color next to itself where the circle closes.
  if (count > 1 && i === count - 1 && i % SLICE_COLORS.length === 0) return SLICE_COLORS[2];
  return SLICE_COLORS[i % SLICE_COLORS.length];
}

function short(name: string, max: number) {
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

/** The angle (degrees) of a computed CSS transform (a rotation). */
function angleOf(transform: string) {
  const m = transform.match(/^matrix\(([^,]+),\s*([^,]+)/);
  return m ? (Math.atan2(Number(m[2]), Number(m[1])) * 180) / Math.PI : 0;
}

/**
 * The wheel, turned to `rotation` degrees (clockwise). Up to WHEEL_MAX_SLICES
 * names are written on their slices; more than that, the slices are plain
 * alternating colors and a big name box under the pointer shows the name of
 * the slice at the pointer, as the wheel turns.
 */
function Wheel({
  entrants,
  rotation,
  animate,
  spinning,
  manual = false,
  epic = false,
  onDone,
}: {
  entrants: Entrant[];
  rotation: number;
  animate: boolean;
  /** A draw is being animated. */
  spinning: boolean;
  /** An Epic spin is turning it (and filling the name box): leave both alone. */
  manual?: boolean;
  /** Epic mode: the motion-blur layer for full speed. */
  epic?: boolean;
  onDone: () => void;
}) {
  const n = entrants.length;
  const big = n > WHEEL_MAX_SLICES;
  const R = 100;
  const slice = 360 / Math.max(n, 1);
  const fontSize = n <= 6 ? 11 : n <= 12 ? 9 : n <= 20 ? 7 : 5.5;
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const point = (deg: number) => `${(R * Math.cos(rad(deg))).toFixed(3)} ${(R * Math.sin(rad(deg))).toFixed(3)}`;
  const spinRef = useRef<SVGGElement>(null);
  const nameRef = useRef<HTMLSpanElement>(null);

  // The name box. Written here, not by React, so it can change every frame;
  // React never renders a name into it, so it can't give away the winner the
  // moment a spin starts (the rotation already points at them then).
  useLayoutEffect(() => {
    const box = nameRef.current;
    if (!big || !box || manual) return;
    const show = (deg: number) => {
      const name = entrants[sliceAtPointer(deg, n)]?.name ?? "";
      if (box.textContent !== name) box.textContent = name;
    };
    if (!spinning || !animate) {
      show(rotation);
      return;
    }
    // The usual spin is a CSS transition: follow the wheel as it's drawn.
    let raf = 0;
    const follow = () => {
      if (spinRef.current) show(angleOf(getComputedStyle(spinRef.current).transform));
      raf = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(raf);
  }, [big, manual, spinning, animate, rotation, entrants, n]);

  return (
    <div className="relative size-[min(100cqw,calc(100cqh-0.75rem),720px)]">
      {/* Pointer */}
      <svg
        aria-hidden="true"
        viewBox="0 0 40 40"
        data-epic-pointer
        className="absolute -top-3 left-1/2 z-20 size-[clamp(2rem,12cqmin,4rem)] origin-[50%_15%] -translate-x-1/2 drop-shadow-lg"
      >
        <path d="M4 4 H36 L20 36 Z" fill="#f0c413" stroke="#081f40" strokeWidth="3" strokeLinejoin="round" />
      </svg>
      <svg
        aria-hidden="true"
        viewBox="-104 -104 208 208"
        className="size-full drop-shadow-[0_30px_60px_rgb(0_0_0/0.6)]"
        data-testid="raffle-wheel"
        data-epic-target
      >
        <circle r="103" fill="#081f40" stroke="#f0c413" strokeWidth="2" />
        <g
          ref={spinRef}
          data-epic-spin
          style={{
            transform: manual ? undefined : `rotate(${rotation}deg)`,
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
                <g key={e.user_id} data-name={e.name}>
                  <path d={`M0 0 L${point(a0)} A${R} ${R} 0 ${slice > 180 ? 1 : 0} 1 ${point(a1)} Z`} fill={c.fill} />
                  {!big && (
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
                  )}
                </g>
              );
            })}
        </g>
        <circle r="13" fill="#081f40" stroke="#f0c413" strokeWidth="3" />
        <circle r="4" fill="#f0c413" />
      </svg>
      {epic && n > 1 && (
        // At full speed the slices blur into rings of color: this layer fades
        // in over the wheel (only its opacity changes, so it's cheap to draw).
        <div
          aria-hidden="true"
          data-epic-blur
          className="pointer-events-none absolute inset-[1.92%] rounded-full opacity-0"
          style={{
            background: `radial-gradient(circle, #081f40 0 12%, transparent 13%), conic-gradient(${entrants
              .map((_, i) => `${sliceColor(i, n).fill} ${((i + 0.5) * slice).toFixed(2)}deg`)
              .join(", ")}, ${sliceColor(0, n).fill} 360deg)`,
          }}
        />
      )}
      {big && (
        // Sized to the wheel (a container of its own).
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 [container-type:size]">
          <div className="absolute top-[15cqw] left-1/2 flex max-w-[84cqw] -translate-x-1/2 justify-center rounded-[3cqw] border-[0.7cqw] border-maize bg-navy/92 px-[4cqw] py-[1.2cqw] shadow-[0_10px_30px_rgb(0_0_0/0.55)]">
            <span
              ref={nameRef}
              data-wheel-name
              data-testid="wheel-name"
              className="truncate font-display text-[clamp(1.25rem,8.5cqw,4rem)] leading-tight font-extrabold text-maize"
            />
          </div>
        </div>
      )}
      <p className="sr-only">{n === 0 ? "The wheel is empty." : `${n} names on the wheel.`}</p>
    </div>
  );
}
