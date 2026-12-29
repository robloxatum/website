"use client";

import { useEffect, useRef, useState } from "react";
import { timerEnd, type ProjectorTimer } from "./projector";

/** What's left on the timer, in ms, counted here between replies (never by this computer's clock, which may be wrong). */
export function useTimerLeft(timer: ProjectorTimer): number {
  const [left, setLeft] = useState(timer.left_ms);
  const end = useRef<number | null>(null);
  // Every reply is a new object, so this runs for each.
  useEffect(() => {
    end.current = timer.running ? timerEnd(end.current, timer.left_ms, performance.now()) : null;
  }, [timer]);
  const { running } = timer;
  useEffect(() => {
    if (!running) return;
    const tick = () => end.current !== null && setLeft(end.current - performance.now());
    const first = requestAnimationFrame(tick);
    const t = setInterval(tick, 200);
    return () => {
      cancelAnimationFrame(first);
      clearInterval(t);
    };
  }, [running]);
  return running ? left : timer.left_ms;
}
