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
  countSkips,
  unshownDraw,
  wheelBlur,
  wheelColorIndex,
  wheelTarget,
  WHEEL_MAX_SLICES,
  type DrawResult,
  type Entrant,
} from "@/lib/raffle";
import { attempt } from "@/lib/attempt";
import { createClient } from "@/lib/supabase/client";
import { drawRaffleWinner, revealRaffleWinner, skipAndRedraw, type DrawResponse } from "@/app/(officer)/officer/actions";
import { useEpicShow, type EpicPlan } from "./EpicShow";
import { EPIC_KEY, SOUND_KEY, useDevicePref } from "./epicPrefs";
import { preloadSounds, setSoundEnabled, unlockSound } from "./epicSound";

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
  initialUnshown,
  initialSkips,
}: {
  eventId: string;
  wheelId: string;
  wheelName: string;
  eventTitle: string;
  initialEntrants: Entrant[];
  /** A draw that was saved but never shown (its reply got lost). */
  initialUnshown: string | null;
  /** Draws on this wheel skipped as "not here". */
  initialSkips: number;
}) {
  const reduced = useReducedMotion();
  const [entrants, setEntrants] = useState(initialEntrants);
  const [phase, setPhase] = useState<Phase>("idle");
  // Who was on the wheel for the current draw (what's drawn while not idle).
  const [pool, setPool] = useState<Entrant[]>([]);
  const [draw, setDraw] = useState<DrawResult | null>(null);
  const [skips, setSkips] = useState(initialSkips);
  const [unshown, setUnshown] = useState(initialUnshown);
  // The current draw, and the last one that was on the screen.
  const drawId = useRef<string | null>(null);
  const shownId = useRef<string | null>(null);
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
  // The name ticker above a big wheel (written as the wheel turns, never by React).
  const nameRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    rotationRef.current = rotation;
  }, [rotation]);
  useEffect(() => setSoundEnabled(soundOn), [soundOn]);
  // The recorded sounds load as soon as they might play (Epic and Sound on).
  useEffect(() => {
    if (epicOn && soundOn) void preloadSounds();
  }, [epicOn, soundOn]);

  const refreshEntrants = useCallback(async () => {
    const supabase = createClient();
    const [{ data }, saved, skipped] = await Promise.all([
      supabase.rpc("raffle_entrants", { p_wheel_id: wheelId }),
      unshownDraw(supabase, wheelId),
      countSkips(supabase, wheelId),
    ]);
    if (Array.isArray(data)) setEntrants(data as Entrant[]);
    if (!saved.error) setUnshown(saved.data?.id ?? null);
    if (!skipped.error) setSkips(skipped.count ?? 0);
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
        body: JSON.stringify({ shown: shownId.current }),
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
      const id = drawId.current;
      shownId.current = id;
      // If this gets lost, the next spin or closing the view says it again.
      void (async () => {
        if (id) await createClient().rpc("mark_raffle_draw_shown", { p_draw_id: id });
        await refreshEntrants();
      })();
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
    // Any sound that didn't load before gets another try.
    if (epicNow && soundOn) void preloadSounds();
    start(async () => {
      const res = await attempt(action, "Connection lost. Try again: if a winner was already picked, you'll see them now.");
      if (!res.draw || !res.pool) {
        setError(res.error ?? "Couldn't draw a winner. Please try again.");
        if (isRedraw && res.skipped) {
          // They're off the wheel, with nobody drawn: start over from a fresh spin.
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
      drawId.current = won.draw_id;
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

  const spin = () => run(() => drawRaffleWinner(wheelId, draw?.draw_id ?? null), false);
  // "Not here": the server takes them off this wheel and draws someone else.
  const redraw = () => {
    if (!draw) return;
    run(() => skipAndRedraw(wheelId, draw.draw_id), true);
  };
  const reveal = () => {
    if (!draw || fullName) return;
    const id = draw.draw_id;
    startReveal(async () => {
      const res = await attempt(() => revealRaffleWinner(id));
      if (res.name) setFullName(res.name);
      else setError(res.error ?? "Couldn't load the name.");
    });
  };

  const busy = pending || phase === "spinning" || epic.active;
  // A saved winner nobody has seen: they come up before anyone else is drawn.
  const saved = unshown !== null && unshown !== draw?.draw_id;
  const cantSpin = busy || (entrants.length === 0 && !saved);
  const notice = error ?? (saved && !busy ? "A winner was picked but never shown. Show them before the next spin." : null);
  const epicResult = !!epicPlan && phase === "result";
  // Over 30 names: one centered column (title, name ticker, wheel, buttons).
  const big = shown.length > WHEEL_MAX_SLICES;
  const won = phase === "result" && draw;
  // The usual spin: the ticker shows the slice at the pointer (the Epic show
  // writes it itself).
  const showAngle = useCallback(
    (deg: number) => {
      const box = nameRef.current;
      const name = shown[sliceAtPointer(deg, shown.length)]?.name ?? "";
      if (box && box.textContent !== name) box.textContent = name;
    },
    [shown],
  );
  const wheel = (
    <Wheel
      entrants={shown}
      rotation={spinKey === 0 ? startRotation(shown.length) : rotation}
      animate={!reduced && !epicPlan}
      spinning={phase === "spinning"}
      manual={manual}
      onAngle={showAngle}
      onDone={() => finish(spinKey)}
    />
  );
  const tickerText = "font-display text-[clamp(1.5rem,5.4vmin,3rem)] leading-tight font-extrabold";

  return (
    <ProjectorShell
      exitHref={`/officer/events/${eventId}?tab=raffle`}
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
            {/* So the room can see how often a winner was passed over. */}
            <span className="inline-flex items-center gap-1.5 font-semibold text-fg" data-testid="skip-count">
              <UserX aria-hidden="true" className="size-4 text-maize sm:size-6" />
              {skips} skipped
            </span>
          </p>
        </div>

        {big ? (
          <div className="mt-2 flex min-h-0 flex-1 flex-col items-center gap-2 sm:mt-4 sm:gap-3">
            <div ref={stageRef} className="flex min-h-0 w-full flex-1 flex-col items-center">
              {/* The name ticker: the name at the pointer as the wheel turns,
                  then the winner (click: their full name). */}
              {won ? (
                <div
                  data-epic-ticker
                  data-testid={epicResult ? "epic-result" : undefined}
                  className={`relative isolate z-10 w-full max-w-[38rem] shrink-0 animate-pop overflow-hidden rounded-2xl border-2 border-maize bg-maize/15 ${
                    epicResult
                      ? "shadow-[0_0_0_2px_rgb(240_196_19/0.7),0_0_60px_10px_rgb(240_196_19/0.4)]"
                      : "shadow-[0_0_0_1px_rgb(240_196_19/0.5),0_0_36px_4px_rgb(240_196_19/0.3)]"
                  }`}
                >
                  {epicResult && (
                    // Slow gold rays behind the winner (inside the ticker: they never change its size).
                    <div
                      aria-hidden="true"
                      className="absolute top-1/2 left-1/2 -z-10 size-[250vmax] -translate-1/2 animate-[epic-spin_24s_linear_infinite] opacity-40 [background:repeating-conic-gradient(from_0deg,rgb(240_196_19/0.22)_0deg_4deg,transparent_4deg_12deg)]"
                    />
                  )}
                  <button
                    type="button"
                    onClick={reveal}
                    disabled={revealing}
                    aria-describedby="reveal-hint"
                    className={`flex w-full items-center justify-center gap-[0.35em] px-4 py-1.5 text-maize hover:bg-white/5 sm:py-2 ${tickerText}`}
                  >
                    <Sparkles aria-hidden="true" className="size-[0.6em] shrink-0" />
                    <span data-testid="wheel-name" className="truncate [filter:drop-shadow(0_0_0.25em_rgb(240_196_19/0.6))]">
                      {draw.name}
                    </span>
                    <Sparkles aria-hidden="true" className="size-[0.6em] shrink-0" />
                  </button>
                </div>
              ) : (
                <div
                  aria-hidden="true"
                  data-epic-ticker
                  className="z-10 flex w-full max-w-[38rem] shrink-0 justify-center rounded-2xl border-2 border-maize/45 bg-navy/90 px-4 py-1.5 shadow-[0_10px_30px_rgb(0_0_0/0.45)] sm:py-2"
                >
                  {/* Written as the wheel turns (showAngle, or the Epic show), never by React. */}
                  <span ref={nameRef} data-wheel-name data-testid="wheel-name" className={`truncate text-fg ${tickerText}`} />
                </div>
              )}
              <div className="flex min-h-32 w-full flex-1 items-center justify-center pt-3 [container-type:size]">{wheel}</div>
            </div>

            {/* Under the wheel. Every state takes the same room (stacked in one
                grid cell), so the wheel keeps its size as they change. */}
            <div className="grid w-full max-w-xl shrink-0 justify-items-center text-center *:[grid-area:1/1]">
              <div className={`flex w-full flex-col items-center gap-2 sm:gap-3 ${won ? "" : "invisible"}`}>
                {fullName ? (
                  <p className="flex h-7 items-center text-lg font-semibold text-fg sm:text-2xl" data-testid="full-name">
                    {fullName}
                  </p>
                ) : (
                  <p id="reveal-hint" className="flex h-7 items-center text-xs text-fg-3 sm:text-sm">
                    {revealing ? "Loading…" : "Click the name to show their full name"}
                  </p>
                )}
                <div className="flex w-full flex-wrap justify-center gap-2 sm:gap-3">
                  <button type="button" onClick={spin} disabled={cantSpin} className={button({ size: "lg", className: "flex-1 sm:flex-none" })}>
                    <RotateCw aria-hidden="true" />
                    {saved ? "Show winner" : "Spin again"}
                  </button>
                  <button type="button" onClick={redraw} disabled={busy} className={button({ variant: "secondary", size: "lg", className: "flex-1 sm:flex-none" })}>
                    <UserX aria-hidden="true" />
                    Not here? Draw again
                  </button>
                </div>
              </div>
              <div className={`self-center ${phase === "idle" ? "" : "invisible"}`}>
                <button type="button" onClick={spin} disabled={cantSpin} className={button({ size: "lg", className: "min-w-48 text-xl" })}>
                  <RotateCw aria-hidden="true" />
                  {pending ? "Drawing…" : saved ? "Show winner" : "Spin"}
                </button>
              </div>
              <p className={`self-center font-display text-2xl font-bold text-fg sm:text-4xl ${phase === "spinning" ? "" : "invisible"}`}>Spinning…</p>
            </div>
            <p aria-live="polite" className="sr-only">
              {won ? `Winner: ${draw.name}` : ""}
            </p>
            {notice && (
              <p role="alert" className="shrink-0 text-base font-semibold text-bad sm:text-lg">
                {notice}
              </p>
            )}
          </div>
        ) : (
          <>
            {/* The wheel takes whatever is left (phones: between the title and the
                buttons; wide screens: beside them), sized to the smaller side. */}
            <div className="mt-3 flex min-h-0 flex-1 flex-col items-center gap-3 sm:mt-6 sm:gap-6 lg:flex-row lg:gap-12">
              <div ref={stageRef} className="flex min-h-32 w-full flex-1 items-center justify-center pt-3 [container-type:size] lg:h-full">
                {wheel}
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
                    <button type="button" onClick={spin} disabled={cantSpin} className={button({ size: "lg", className: "flex-1 sm:flex-none" })}>
                      <RotateCw aria-hidden="true" />
                      {saved ? "Show winner" : "Spin again"}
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
                      disabled={cantSpin}
                      className={button({ size: "lg", className: "min-w-48 text-xl" })}
                    >
                      <RotateCw aria-hidden="true" />
                      {pending ? "Drawing…" : saved ? "Show winner" : "Spin"}
                    </button>
                  )
                )}
                {phase === "idle" && entrants.length === 0 && !saved && (
                  <p className="text-base text-fg-2 sm:text-lg">Nobody to draw yet. Members who check in to this event show up here.</p>
                )}
                {notice && (
                  <p role="alert" className="text-base font-semibold text-bad sm:text-lg">
                    {notice}
                  </p>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </ProjectorShell>
  );
}

/** Maize and blue, in this order around every wheel (see wheelColorIndex). */
const SLICE_COLORS = [
  { fill: "#0b2a4a", text: "#ffffff" }, // navy
  { fill: "#f2c40f", text: "#081f40" }, // maize
  { fill: "#1e4f8a", text: "#ffffff" }, // blue
  { fill: "#f7dc6f", text: "#081f40" }, // light maize
];

function sliceColor(i: number, count: number) {
  return SLICE_COLORS[wheelColorIndex(i, count)];
}

/**
 * How the wheel looks spinning fast: its colors averaged (as light mixes,
 * in linear light), weighted by how many slices have each.
 */
function blurColor(count: number) {
  const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const srgb = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  const sum = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    const hex = sliceColor(i, count).fill;
    for (let k = 0; k < 3; k++) sum[k] += lin(parseInt(hex.slice(1 + 2 * k, 3 + 2 * k), 16));
  }
  return `rgb(${sum.map((v) => Math.round(srgb(v / Math.max(count, 1)))).join(" ")})`;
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
 * colors, and `onAngle` hears where the wheel is (as drawn) so the name
 * ticker above it can show the slice at the pointer.
 */
function Wheel({
  entrants,
  rotation,
  animate,
  spinning,
  manual = false,
  onAngle,
  onDone,
}: {
  entrants: Entrant[];
  rotation: number;
  animate: boolean;
  /** A draw is being animated. */
  spinning: boolean;
  /** An Epic spin is turning it (and filling the name ticker): leave both alone. */
  manual?: boolean;
  /** Big wheels: where the wheel is, as drawn (every frame while it spins). */
  onAngle?: (deg: number) => void;
  onDone: () => void;
}) {
  const n = entrants.length;
  const big = n > WHEEL_MAX_SLICES;
  const R = 100;
  const slice = 360 / Math.max(n, 1);
  const fontSize = n <= 6 ? 12 : n <= 12 ? 10 : n <= 20 ? 7.5 : 6;
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const point = (deg: number) => `${(R * Math.cos(rad(deg))).toFixed(3)} ${(R * Math.sin(rad(deg))).toFixed(3)}`;
  const spinRef = useRef<SVGGElement>(null);
  const blurRef = useRef<HTMLDivElement>(null);

  // Where the wheel is, as drawn: a big wheel's name ticker shows the slice
  // at the pointer (not through React state, so it can change every frame,
  // and so the winner can't show the moment a spin starts: the rotation
  // already points at them then), and the wheel blurs at speed.
  useLayoutEffect(() => {
    const blur = blurRef.current;
    const tick = big ? onAngle : undefined;
    if (manual) return;
    if (!spinning || !animate) {
      tick?.(rotation);
      return;
    }
    // The usual spin is a CSS transition: follow the wheel as it's drawn,
    // blurring it at speed (its slices would strobe).
    let raf = 0;
    let last: { t: number; deg: number } | null = null;
    const follow = () => {
      if (spinRef.current) {
        const deg = angleOf(getComputedStyle(spinRef.current).transform);
        const t = performance.now();
        tick?.(deg);
        if (blur && last && t > last.t) {
          const turned = ((deg - last.deg + 540) % 360) - 180;
          blur.style.opacity = String(wheelBlur((turned * 1000) / (t - last.t), n));
        }
        last = { t, deg };
      }
      raf = requestAnimationFrame(follow);
    };
    follow();
    return () => {
      cancelAnimationFrame(raf);
      if (blur) blur.style.opacity = "0";
    };
  }, [big, manual, spinning, animate, rotation, onAngle, n]);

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
          // The slices change at once. With reduced motion, globals.css gives
          // everything a 0.01ms transition: they'd keep their old shapes for one
          // frame, and the pointer would be on a neighbor of the winner.
          className="[&_*]:transition-none"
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
                  <path
                    d={`M0 0 L${point(a0)} A${R} ${R} 0 ${slice > 180 ? 1 : 0} 1 ${point(a1)} Z`}
                    fill={c.fill}
                    // A thin dark line between slices.
                    stroke="#061a30"
                    strokeWidth={big ? 0.45 : 0.7}
                    strokeLinejoin="round"
                  />
                  {!big && (
                    <text
                      transform={`rotate(${mid})`}
                      x={R - 7}
                      textAnchor="end"
                      dominantBaseline="middle"
                      // As big as fits between the rim and the hub (about 0.62em a letter).
                      fontSize={Math.min(fontSize, 74 / (short(e.name, 18).length * 0.62)).toFixed(2)}
                      fontWeight="800"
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
      {n > 1 && (
        // At speed the slices blur: this layer fades in over the wheel (only
        // its opacity changes, so it's cheap to draw), one even color, as a
        // fast wheel really looks, so its high-contrast slices can't strobe.
        // The hub shows through.
        <div
          ref={blurRef}
          aria-hidden="true"
          data-epic-blur
          className="pointer-events-none absolute inset-[1.92%] rounded-full opacity-0"
          style={{
            // closest-side: the stops are shares of the wheel's radius (the hub ends at 14.5%).
            background: `radial-gradient(circle closest-side, transparent 0 14.5%, ${blurColor(n)} 14.5%, color-mix(in srgb, ${blurColor(n)}, #081f40 30%) 100%)`,
          }}
        />
      )}
      <p className="sr-only">{n === 0 ? "The wheel is empty." : `${n} names on the wheel.`}</p>
    </div>
  );
}
