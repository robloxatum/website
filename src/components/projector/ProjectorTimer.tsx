"use client";

import { Pause, Timer } from "lucide-react";
import { useEffect, useRef } from "react";
import { silence, TIMER_BELL_MS, timerBell } from "@/app/(present)/officer/events/[id]/raffle/[wheelId]/epicSound";
import { TIMER_LINGER_MS, timerText, type ProjectorTimer } from "@/lib/projector";
import { useTimerLeft } from "@/lib/use-timer-left";

/** Seen this long after zero, it stays quiet. */
const LATE_MS = 3_000;

/** The bell, once, when this screen sees the timer reach zero (not when it opens after that). */
function useBell(left: number, muted: boolean) {
  const armed = useRef(false);
  const rangAt = useRef(-Infinity);
  const over = left <= 0;
  // This computer was asleep at zero: no bell minutes after.
  const late = left < -LATE_MS;
  useEffect(() => {
    if (!over) armed.current = true;
    else if (armed.current) {
      armed.current = false;
      if (muted || late) return;
      rangAt.current = performance.now();
      timerBell();
    }
  }, [over, muted, late]);
  // Muted while it rings: it stops.
  useEffect(() => {
    if (muted && performance.now() - rangAt.current < TIMER_BELL_MS) silence();
  }, [muted]);
}

/** Filling the screen. */
export function TimerBig({ timer, title }: { timer: ProjectorTimer; title: string }) {
  const left = useTimerLeft(timer);
  useBell(left, timer.muted);
  const text = timerText(left);
  const over = left <= 0;
  // As big as fits: a digit is about 0.66 of the font size wide, a colon about 0.34.
  const wide = [...text].reduce((n, c) => n + (c === ":" ? 0.34 : 0.66), 0);
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-center sm:gap-6" data-testid="timer-big">
      <h1 className="line-clamp-2 text-xl leading-tight text-fg-2 sm:text-4xl">{title}</h1>
      <p role="timer" aria-label="Time left" className={`font-display leading-none font-extrabold tabular-nums ${left <= 10_000 ? "text-maize" : "text-fg"}`} style={{ fontSize: `min(${(86 / wide).toFixed(1)}vw, 58dvh)` }}>
        {text}
      </p>
      <p role="status" className="min-h-8 font-display text-2xl font-bold text-maize sm:min-h-14 sm:text-5xl">
        {over ? "Time's up!" : timer.running ? "" : "Paused"}
      </p>
    </div>
  );
}

/** In the top corner, while something else shows. */
export function TimerCorner({ timer }: { timer: ProjectorTimer }) {
  const left = useTimerLeft(timer);
  useBell(left, timer.muted);
  if (left <= -TIMER_LINGER_MS) return null;
  const over = left <= 0;
  const Icon = timer.running ? Timer : Pause;
  return (
    <div className={`flex shrink-0 items-center gap-1.5 rounded-xl border px-2.5 py-1 sm:gap-3 sm:rounded-2xl sm:px-5 sm:py-1.5 ${over ? "border-maize bg-maize text-navy" : "border-line bg-surface text-fg"}`} data-testid="timer-corner">
      <Icon aria-hidden="true" className={`size-4 shrink-0 sm:size-8 ${over ? "" : "text-maize"}`} />
      <p role="timer" aria-label="Time left" className="font-display text-xl leading-tight font-extrabold whitespace-nowrap tabular-nums sm:text-5xl">
        {over ? "Time's up!" : timerText(left)}
      </p>
      {!timer.running && <span className="sr-only">Paused</span>}
    </div>
  );
}
