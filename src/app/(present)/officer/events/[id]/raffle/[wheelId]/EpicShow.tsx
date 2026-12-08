"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EPIC_SPIN, EPIC_SPIN_MS, epicSpinCurve, epicTicker, sliceAtPointer, wheelBlur, type EpicEnding } from "@/lib/raffle";
import { EpicParticles } from "./epicParticles";
import { bigHit, boom, drumrollTo, silence, startDrumroll, stopDrumroll, tick, winSting } from "./epicSound";

// The "Epic" raffle spin: lights down, drumroll, a 3 · 2 · 1 countdown, an
// 8-second spin with sparks and a slow-motion finish, then a flash, confetti,
// fireworks and the winner's name huge in the middle. It only animates to the
// result the server already drew (passed in as the plan).

/** How the spin moves, worked out from the server's winner. */
export type EpicPlan = {
  key: number;
  reduced: boolean;
  winner: string;
  /** The wheel's rotation before and after (degrees), and one slice's angle. */
  from: number;
  to: number;
  slice: number;
  /** How it ends (only the animation: it always stops on `to`). */
  ending: EpicEnding;
  /** Every slice's name, for the name box of a wheel too big to label. */
  names: string[];
};

type Step = "dim" | "count" | "spin" | "reveal" | "settling" | "settled";
/** A lit oval; fully lit out to `clear` (a share of its radius), then fading. */
type Spot = { x: number; y: number; rx: number; ry: number; clear?: number };

const COUNT_STEP_MS = 800;
const DIM_MS = 600; // lights down before the "3"
const COUNT_MS = DIM_MS + 3 * COUNT_STEP_MS;
const REVEAL_MS = 4600; // the big reveal, before it settles
const PAUSE_MS = 450; // after the wheel stops: a beat of silence, then the big hit
// Ticks play this long after the frame that worked them out, each at its own
// crossing time, so ticks within one frame stay evenly spaced.
const TICK_LAG_S = 0.03;
const CALM_COUNT_MS = 900;
const CALM_REVEAL_MS = 3200;

const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));

/**
 * The Epic show. `stageRef`: the box the wheel is in. `shakeRef`: what
 * shakes on each countdown number. `onLand(key)` is called when the winner is
 * on screen. Returns the overlay to render, `play(plan)`, `end()` (stop it now, sound included), and whether a show
 * is running (the Epic switch is locked then).
 */
export function useEpicShow({
  stageRef,
  shakeRef,
  onLand,
}: {
  stageRef: React.RefObject<HTMLElement | null>;
  shakeRef: React.RefObject<HTMLElement | null>;
  onLand: (key: number) => void;
}) {
  const [show, setShow] = useState<{ key: number; step: Step; count: number | null; winner: string; reduced: boolean; spot: Spot | null; lit: Spot[] } | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const frame = useRef(0);
  const fx = useRef<EpicParticles | null>(null);
  const onLandRef = useRef(onLand);
  useEffect(() => {
    onLandRef.current = onLand;
  });

  const stop = useCallback(() => {
    for (const t of timers.current) clearTimeout(t);
    timers.current = [];
    cancelAnimationFrame(frame.current);
    frame.current = 0;
  }, []);

  // The running show's landing (until it lands).
  const landing = useRef<(() => void) | null>(null);

  // Ends the show at once: nothing keeps running or playing, and the winner
  // is shown (Exit, or leaving the page).
  const end = useCallback(() => {
    stop();
    silence();
    fx.current?.clear();
    landing.current?.();
    setShow((s) => s && { ...s, step: "settled", count: null });
  }, [stop]);

  // Leaving the page mid-show (Next may keep it, hidden, for Back): the show
  // skips to the end, so coming back shows the winner, not a countdown stuck
  // on "2". A layout effect: it runs before the page is hidden (Next keeps it
  // in an <Activity>).
  useLayoutEffect(
    () => () => {
      end();
      fx.current?.destroy();
    },
    [end],
  );

  const canvasRef = useCallback((el: HTMLCanvasElement | null) => {
    if (!el) return;
    fx.current?.destroy();
    fx.current = new EpicParticles(el);
  }, []);

  useEffect(() => {
    const onResize = () => fx.current?.resize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const settle = useCallback(
    (key: number) => {
      setShow((s) => (s && s.key === key && s.step === "reveal" ? { ...s, step: "settling" } : s));
      fx.current?.stopDrizzle();
      timers.current.push(setTimeout(() => setShow((s) => (s && s.key === key ? { ...s, step: "settled" } : s)), 450));
    },
    [],
  );

  const play = useCallback(
    (plan: EpicPlan) => {
      stop();
      fx.current?.clear();
      const stage = stageRef.current;
      const spinEl = stage?.querySelector<HTMLElement | SVGElement>("[data-epic-spin]") ?? null;
      const blurEl = stage?.querySelector<HTMLElement>("[data-epic-blur]") ?? null;
      const pointer = stage?.querySelector<HTMLElement | SVGElement>("[data-epic-pointer]") ?? null;
      const nameBox = stage?.querySelector<HTMLElement>("[data-wheel-name]") ?? null;
      let shownName = -1;
      const target = stage?.querySelector("[data-epic-target]")?.getBoundingClientRect() ?? null;
      const later = (ms: number, f: () => void) => timers.current.push(setTimeout(f, ms));

      // Where the wheel is: `pos` slices from the start, or (`end`) exactly
      // where the server's winner is. The name box (a wheel too big to label)
      // shows the slice at the pointer in this same frame.
      const place = (pos: number, speed: number, end = false) => {
        if (!spinEl) return;
        const deg = end ? plan.to : plan.from + pos * plan.slice;
        spinEl.style.transform = `rotate(${deg}deg)`;
        if (blurEl) {
          blurEl.style.transform = `rotate(${deg}deg)`;
          blurEl.style.opacity = String(wheelBlur(speed * plan.slice, Math.round(360 / plan.slice)));
        }
        if (nameBox && plan.names.length) {
          const i = sliceAtPointer(deg, plan.names.length);
          if (i !== shownName) {
            shownName = i;
            nameBox.textContent = plan.names[i];
          }
        }
      };
      place(0, 0);

      const spot: Spot | null = target
        ? {
            x: target.left + target.width / 2,
            y: target.top + target.height / 2,
            rx: (target.width / 2) * 1.3,
            ry: (target.height / 2) * 1.3,
          }
        : null;
      // The name ticker above a big wheel stays lit too.
      const ticker = stage?.querySelector("[data-epic-ticker]")?.getBoundingClientRect() ?? null;
      const lit: Spot[] = ticker
        ? [{ x: ticker.left + ticker.width / 2, y: ticker.top + ticker.height / 2, rx: ticker.width * 0.72, ry: ticker.height * 1.3, clear: 0.82 }]
        : [];
      const base = { key: plan.key, winner: plan.winner, reduced: plan.reduced, spot, lit };

      const placeEnd = () => {
        cancelAnimationFrame(frame.current);
        frame.current = 0;
        place(0, 0, true);
      };
      // The winner is on screen: the page shows the result. Also what leaving
      // mid-show runs (no sound then).
      const land = () => {
        landing.current = null;
        placeEnd();
        onLandRef.current(plan.key);
      };
      landing.current = land;

      if (plan.reduced) {
        // Calm: a soft dim, the numbers one by one, then a fade-in reveal.
        // No spinning, shaking, flashing or confetti.
        setShow({ ...base, step: "dim", count: null });
        startDrumroll(3 * CALM_COUNT_MS);
        for (const [i, n] of [3, 2, 1].entries()) {
          later(300 + i * CALM_COUNT_MS, () => setShow((s) => s && { ...s, step: "count", count: n }));
        }
        later(300 + 3 * CALM_COUNT_MS, () => {
          land();
          stopDrumroll();
          winSting();
          setShow((s) => s && { ...s, step: "reveal", count: null });
          later(CALM_REVEAL_MS, () => settle(plan.key));
        });
        return;
      }

      // 1. Lights down, drumroll, 3 · 2 · 1.
      setShow({ ...base, step: "dim", count: null });
      // Only the drumroll (and a boom on each number) until the wheel moves.
      startDrumroll(COUNT_MS);
      for (const [i, n] of [3, 2, 1].entries()) {
        later(DIM_MS + i * COUNT_STEP_MS, () => {
          setShow((s) => s && { ...s, step: "count", count: n });
          boom();
          shakeRef.current?.animate(
            [
              { translate: "0 0" },
              { translate: "-10px 6px" },
              { translate: "9px -7px" },
              { translate: "-6px -4px" },
              { translate: "4px 3px" },
              { translate: "0 0" },
            ],
            { duration: 340, easing: "ease-out" },
          );
        });
      }

      // 2. The spin.
      later(COUNT_MS, () => {
        setShow((s) => s && { ...s, step: "spin", count: null });
        const t0 = performance.now();
        // A tick each time a slice edge passes the pointer (either way).
        const ticker = epicTicker(plan.from / plan.slice);
        const flick = () =>
          pointer?.animate([{ rotate: "0deg" }, { rotate: "-16deg" }, { rotate: "0deg" }], { duration: 160, easing: "ease-out" });
        const ticks = (times: number[], speed: number) => {
          if (!times.length) return;
          const now = performance.now();
          // Louder as the wheel slows down.
          for (const at of times) tick(1 - clamp(Math.abs(speed) / 20), TICK_LAG_S - (now - (t0 + at)) / 1000);
          if (Math.abs(speed) < 12) flick();
        };
        // The drumroll steps back under the ticks, then builds through the crawl.
        drumrollTo(0.45, 0.3);
        later(EPIC_SPIN.fastMs, () => drumrollTo(0.6, EPIC_SPIN.crawlMs / 1000));
        const distance = (plan.to - plan.from) / plan.slice;
        const into = plan.to / plan.slice - Math.floor(plan.to / plan.slice);
        // The crawl: the last few names, but never more than about half a turn.
        const curve = epicSpinCurve(distance, into, Math.min(4, 160 / plan.slice), plan.ending);
        const rim = stage?.querySelector("[data-epic-target]")?.getBoundingClientRect() ?? null;
        const step = (now: number) => {
          const t = now - t0;
          if (t >= EPIC_SPIN_MS) return;
          const { pos, speed } = curve(t);
          place(pos, speed);
          // The ticks come from the same position that was just drawn.
          ticks(ticker(t, pos), speed);
          if (rim && fx.current) {
            const strength = clamp((speed * plan.slice - 250) / 1200);
            if (strength > 0) fx.current.sparks(rim.left + rim.width / 2, rim.top + rim.height / 2, (rim.width / 2) * 0.97, strength);
          }
          frame.current = requestAnimationFrame(step);
        };
        frame.current = requestAnimationFrame(step);

        // 3. It stops on the winner (a timer, not the last frame, so a hidden
        // tab still lands). The drumroll cuts out, a beat of silence, then the
        // reveal.
        later(EPIC_SPIN_MS, () => {
          placeEnd();
          ticks(ticker(performance.now() - t0, distance), 0);
          stopDrumroll(false);
          later(PAUSE_MS, () => {
            land();
            bigHit();
            later(120, winSting);
            setShow((s) => s && { ...s, step: "reveal" });
            const f = fx.current;
            if (f) {
              f.cannons();
              later(250, () => f.firework());
              later(650, () => f.firework());
              later(1100, () => f.firework());
              later(1700, () => f.firework());
              later(1500, () => f.drizzle(3200));
            }
            later(REVEAL_MS, () => settle(plan.key));
          });
        });
      });
    },
    [settle, shakeRef, stageRef, stop],
  );

  const active = !!show && show.step !== "settled";
  const showKey = show?.key;
  // Skipping to the end: the sound stops at once too, and nothing still
  // waiting (the win sting, fireworks) starts after.
  const settleNow = useCallback(() => {
    if (showKey === undefined) return;
    stop();
    silence();
    settle(showKey);
  }, [settle, showKey, stop]);

  const overlay =
    show && typeof document !== "undefined"
      ? createPortal(<EpicOverlay show={show} onSettle={settleNow} canvasRef={canvasRef} />, document.body)
      : null;

  return { play, end, active, step: show?.step ?? null, overlay };
}

function EpicOverlay({
  show,
  onSettle,
  canvasRef,
}: {
  show: { key: number; step: Step; count: number | null; winner: string; reduced: boolean; spot: Spot | null; lit: Spot[] };
  onSettle: () => void;
  canvasRef: (el: HTMLCanvasElement | null) => void;
}) {
  const { step, count, winner, reduced, spot, lit } = show;
  const lightsDown = step === "dim" || step === "count" || step === "spin";
  const revealing = step === "reveal" || step === "settling";

  // A click anywhere, or Escape, skips to the settled screen. Clicks still go
  // through (to Exit, say): the overlay never blocks the page.
  useEffect(() => {
    if (step !== "reveal") return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onSettle();
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onSettle);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onSettle);
    };
  }, [step, onSettle]);

  // Dark, with a soft lit oval on the wheel (and on the name ticker, if
  // there is one): each oval is a hole in the mask, and the masks multiply.
  const dark = `rgb(3 9 20 / ${spot ? (reduced ? 0.7 : 0.93) : reduced ? 0.6 : 0.85})`;
  const holes = (spot ? [spot, ...lit] : [])
    .map((s) => `radial-gradient(${s.rx}px ${s.ry}px at ${s.x}px ${s.y}px, transparent ${(s.clear ?? 0.7) * 100}%, black 100%)`)
    .join(", ");
  const lights: React.CSSProperties = holes
    ? { background: dark, maskImage: holes, WebkitMaskImage: holes, maskComposite: "intersect", WebkitMaskComposite: "source-in" }
    : { background: dark };

  return (
    <div aria-hidden="true" data-testid="epic-show" data-step={step} className="pointer-events-none fixed inset-0 z-[60]">
      {/* The lights: down for the countdown and spin, back up for the reveal. */}
      <div
        className="absolute inset-0 transition-opacity duration-[600ms] ease-out"
        style={{ ...lights, opacity: lightsDown ? 1 : 0 }}
      />

      {count !== null && (
        <div
          className="absolute grid place-items-center"
          style={spot ? { left: spot.x, top: spot.y, translate: "-50% -50%" } : { inset: 0 }}
        >
          <span
            key={count}
            data-testid="epic-count"
            ref={reduced ? fadeInFast : undefined}
            className={`relative isolate block font-display leading-none font-black text-maize [paint-order:stroke_fill] [-webkit-text-stroke:0.07em_#081f40] [text-shadow:0_0.04em_0_#081f40,0_0_0.25em_rgb(240_196_19/0.65)] ${
              reduced ? "" : "animate-[epic-count_800ms_cubic-bezier(0.2,0.8,0.2,1)_both]"
            }`}
            style={{ fontSize: "min(62vmin, 30rem)" }}
          >
            {/* A dark halo, so the number stands out from the wheel under it. */}
            <span aria-hidden="true" className="absolute top-1/2 left-1/2 -z-10 size-[1.3em] -translate-1/2 rounded-full bg-[radial-gradient(circle,rgb(3_9_20/0.8)_0%,rgb(3_9_20/0.55)_45%,transparent_70%)]" />
            {count}
          </span>
        </div>
      )}

      <canvas ref={canvasRef} className="absolute inset-0 size-full" />

      {step === "reveal" && !reduced && (
        <div data-testid="epic-flash" className="absolute inset-0 animate-[epic-flash_750ms_ease-out_both] bg-[radial-gradient(circle_at_50%_45%,#ffffff_0%,#fff4c2_35%,#f0c413_100%)] opacity-0" />
      )}

      {revealing && (
        <div
          className={`absolute inset-0 grid place-items-center overflow-hidden bg-[rgb(3_9_20/0.55)] p-4 ${
            step === "settling" ? "animate-[epic-fade-out_450ms_ease-in_both]" : ""
          }`}
          ref={reduced ? fadeInSlow : undefined}
          data-testid="epic-reveal"
        >
          {!reduced && (
            <div
              className="absolute top-1/2 left-1/2 size-[180vmax] -translate-1/2 animate-[epic-spin_14s_linear_infinite] opacity-60 [background:repeating-conic-gradient(from_0deg,rgb(240_196_19/0.38)_0deg_7deg,transparent_7deg_22deg)] [mask-image:radial-gradient(circle,black_0%,black_18%,transparent_55%)]"
            />
          )}
          <div className={`relative flex max-w-[92vw] flex-col items-center ${reduced ? "" : "animate-[epic-slam_650ms_cubic-bezier(0.2,0.9,0.25,1)_both]"}`}>
            <div
              className={`relative z-10 -mb-[0.6em] rounded-xl border-4 border-navy bg-maize px-[0.6em] py-[0.1em] font-display text-[clamp(1.75rem,7vmin,4.5rem)] font-black tracking-wider text-navy shadow-[0_10px_0_#081f40] ${
                reduced ? "-rotate-3" : "animate-[epic-banner_700ms_200ms_cubic-bezier(0.2,0.9,0.3,1.2)_both]"
              }`}
            >
              WINNER!
            </div>
            <div
              className={`rounded-[2rem] border-2 border-[#ffe680] bg-[linear-gradient(160deg,#fff3b0_0%,#f0c413_38%,#c9960a_100%)] px-[0.5em] pt-[0.55em] pb-[0.3em] text-center font-display leading-none font-black break-words text-navy [text-shadow:0_2px_0_rgb(255_255_255/0.5)] ${
                reduced ? "shadow-[0_0_0_3px_rgb(240_196_19/0.9),0_0_60px_10px_rgb(240_196_19/0.4)]" : "animate-[epic-glow_1.6s_ease-in-out_infinite]"
              }`}
              data-testid="epic-winner"
              // As big as fits on one line: about 0.7em a letter, plus the padding.
              style={{ fontSize: `min(20vmin, 11rem, calc(88vw / ${(winner.length * 0.7 + 1.2).toFixed(2)}))` }}
            >
              {winner}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * A calm fade-in when an element appears (Web Animations, which the
 * reduced-motion CSS rule leaves alone). Made once, so a re-render doesn't
 * start it again.
 */
function fadeIn(ms: number) {
  return (el: HTMLElement | null) => {
    el?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: "ease-out", fill: "backwards" });
  };
}
const fadeInFast = fadeIn(400);
const fadeInSlow = fadeIn(700);
