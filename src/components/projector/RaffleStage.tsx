"use client";

import { Sparkles, Users } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useEpicShow } from "@/app/(present)/officer/events/[id]/raffle/[wheelId]/EpicShow";
import { SPIN_MS, startRotation, useReducedMotion, Wheel } from "@/app/(present)/officer/events/[id]/raffle/[wheelId]/Wheel";
import { spinIsOver, type RaffleSpin } from "@/lib/projector";
import { epicEndingInto, epicWheelTo, pickEpicEnding, sliceAtPointer, wheelTarget, WHEEL_MAX_SLICES } from "@/lib/raffle";

const EPIC_TURNS = 10;
const entrants = (names: string[]) => names.map((name, i) => ({ user_id: String(i), name }));

/**
 * The raffle on the projector. An officer spins from their own screen; the
 * database draws the winner and says who was on the wheel, and this only
 * animates to it. Opened or reloaded after the wheel stopped: the winner
 * straight away, with no second spin.
 */
export function RaffleStage({ raffle, eventTitle }: { raffle: { name: string; names: string[]; spin: RaffleSpin | null }; eventTitle: string }) {
  const { name, names, spin } = raffle;
  return spin ? (
    <Spin key={spin.draw_id} spin={spin} wheelName={name} eventTitle={eventTitle} />
  ) : (
    <Layout wheelName={name} eventTitle={eventTitle} count={names.length} side={names.length === 0 ? <Note>Check in to be in the draw!</Note> : <Note>Good luck!</Note>}>
      <Wheel entrants={entrants(names)} rotation={startRotation(names.length)} animate={false} spinning={false} onDone={() => {}} />
    </Layout>
  );
}

const Note = ({ children }: { children: React.ReactNode }) => <p className="font-display text-2xl font-bold text-fg sm:text-5xl">{children}</p>;

function Layout({
  wheelName,
  eventTitle,
  count,
  side,
  stageRef,
  shakeRef,
  children,
}: {
  wheelName: string;
  eventTitle: string;
  count: number;
  side: React.ReactNode;
  stageRef?: React.Ref<HTMLDivElement>;
  shakeRef?: React.Ref<HTMLDivElement>;
  children: React.ReactNode;
}) {
  return (
    <div ref={shakeRef} className="flex min-h-0 flex-1 flex-col">
      <div className="mt-2 shrink-0 text-center sm:mt-4">
        <h1 className="text-2xl leading-tight break-words text-maize sm:text-5xl">{wheelName}</h1>
        <p className="mt-1 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-sm text-fg-2 sm:text-2xl">
          <span>{eventTitle}</span>
          <span className="inline-flex items-center gap-1.5 font-semibold text-fg">
            <Users aria-hidden="true" className="size-4 text-maize sm:size-6" />
            {count} in the draw
          </span>
        </p>
      </div>
      <div className="mt-3 flex min-h-0 flex-1 flex-col items-center gap-3 sm:mt-6 sm:gap-6 lg:flex-row lg:gap-12">
        <div ref={stageRef} className="flex min-h-32 w-full flex-1 items-center justify-center pt-3 [container-type:size] lg:h-full">
          {children}
        </div>
        <div className="flex min-h-24 w-full max-w-xl shrink-0 flex-col items-center justify-center gap-3 text-center sm:gap-5 lg:self-center" aria-live="polite">
          {side}
        </div>
      </div>
    </div>
  );
}

function Spin({ spin, wheelName, eventTitle }: { spin: RaffleSpin; wheelName: string; eventTitle: string }) {
  const reduced = useReducedMotion();
  const n = spin.names.length;
  const winner = spin.names[spin.index] ?? "";
  const [late] = useState(() => spinIsOver(spin));
  // Worked out once, when the spin arrives.
  const [plan] = useState(() => {
    const from = startRotation(n);
    const jitter = Math.random() - 0.5;
    const ending = pickEpicEnding();
    const to = spin.epic && !late ? epicWheelTo(from, spin.index, n, EPIC_TURNS, epicEndingInto(ending, n)) : wheelTarget(from, spin.index, n, late ? 0 : 6, jitter);
    return { from, to, ending };
  });
  const [turning, setTurning] = useState(false);
  const [done, setDone] = useState(late);
  const finish = useCallback(() => setDone(true), []);

  // The usual spin: from standing still to `to`, by a CSS transition.
  const plain = !spin.epic && !late;
  useEffect(() => {
    if (!plain) return;
    if (reduced) {
      const t = setTimeout(finish, 0);
      return () => clearTimeout(t);
    }
    // Two frames: the wheel has been drawn at rest, so the turn is a transition.
    let raf = requestAnimationFrame(() => (raf = requestAnimationFrame(() => setTurning(true))));
    // In case the transition's end never comes (a hidden tab).
    const t = setTimeout(finish, SPIN_MS + 600);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [plain, reduced, finish]);

  const stageRef = useRef<HTMLDivElement>(null);
  const shakeRef = useRef<HTMLDivElement>(null);
  const epic = useEpicShow({ stageRef, shakeRef, onLand: finish });
  const played = useRef(false);
  useLayoutEffect(() => {
    if (!spin.epic || late || played.current) return;
    played.current = true;
    epic.play({ key: 1, reduced, winner, from: plan.from, to: plan.to, slice: 360 / Math.max(n, 1), ending: plan.ending, names: n > WHEEL_MAX_SLICES ? spin.names : [] });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the spin arrives
  }, []);

  const nameRef = useRef<HTMLSpanElement>(null);
  const showAngle = useCallback(
    (deg: number) => {
      const text = spin.names[sliceAtPointer(deg, n)] ?? "";
      if (nameRef.current && nameRef.current.textContent !== text) nameRef.current.textContent = text;
    },
    [spin.names, n],
  );

  return (
    <>
      {epic.overlay}
      <Layout
        wheelName={wheelName}
        eventTitle={eventTitle}
        count={n}
        stageRef={stageRef}
        shakeRef={shakeRef}
        side={
          done ? (
            <div className="w-full animate-pop rounded-3xl border border-maize/50 bg-maize/10 px-4 py-3 sm:px-6 sm:py-8" data-testid="projector-winner">
              <p className="flex items-center justify-center gap-2 text-sm font-semibold tracking-[0.2em] text-fg-2 uppercase sm:text-2xl">
                <Sparkles aria-hidden="true" className="size-4 text-maize sm:size-6" />
                Winner
              </p>
              <p className="mt-1 font-display text-4xl leading-tight font-extrabold break-words text-maize sm:mt-2 sm:text-7xl">{winner}</p>
            </div>
          ) : (
            <>
              <Note>Spinning…</Note>
              {/* Too many names to write on the slices: the one at the pointer, here. */}
              {n > WHEEL_MAX_SLICES && (
                <p aria-hidden="true" data-epic-ticker className="w-full truncate font-display text-3xl font-extrabold text-maize sm:text-6xl">
                  <span ref={nameRef} data-wheel-name />
                </p>
              )}
            </>
          )
        }
      >
        <Wheel
          entrants={entrants(spin.names)}
          rotation={done || turning || spin.epic ? plan.to : plan.from}
          animate={plain && !reduced && turning}
          spinning={!done}
          manual={spin.epic && !done}
          onAngle={showAngle}
          onDone={finish}
        />
      </Layout>
    </>
  );
}
