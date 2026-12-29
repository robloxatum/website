"use client";

import { Bell, BellOff, Expand, Pause, PictureInPicture2, Play, Plus, Square, Timer } from "lucide-react";
import { useId, useState } from "react";
import { button, card, field, label as labelStyle } from "@/components/ui/styles";
import { TIMER_LINGER_MS, timerSeconds, timerText, type ProjectorTimer, type TimerAction } from "@/lib/projector";
import { useTimerLeft } from "@/lib/use-timer-left";
import { controlTimer } from "../projector-actions";
import { useProjector } from "./Projector";

const QUICK = [1, 3, 5, 10];

/** The projector's countdown, on the remote: pick a time, then pause, add a minute or stop. */
export function RemoteTimer() {
  const { eventId, status, pending, run } = useProjector();
  const timer = status?.projector?.timer ?? null;
  const act = (action: TimerAction, seconds?: number) => run(() => controlTimer(eventId, action, seconds));
  return (
    <section aria-labelledby="remote-timer" className={`${card} space-y-3 p-4 sm:p-5`} data-testid="remote-timer">
      <h3 id="remote-timer" className="flex items-center gap-2 text-base text-fg">
        <Timer aria-hidden="true" className="size-5 text-maize" />
        Timer
      </h3>
      {timer ? <Running timer={timer} pending={pending} act={act} /> : <Pick pending={pending || !status} start={(s) => act("start", s)} />}
    </section>
  );
}

function Pick({ pending, start }: { pending: boolean; start: (seconds: number) => void }) {
  const id = useId();
  const [own, setOwn] = useState(false);
  const [minutes, setMinutes] = useState("");
  const [seconds, setSeconds] = useState("");
  const [bad, setBad] = useState(false);
  return (
    <>
      <div className="grid grid-cols-5 gap-2" role="group" aria-label="Start a timer">
        {QUICK.map((m) => (
          <button key={m} type="button" disabled={pending} onClick={() => start(m * 60)} className={button({ variant: "secondary", className: "px-1!" })}>
            {m} min
          </button>
        ))}
        <button type="button" aria-expanded={own} onClick={() => setOwn(!own)} className={button({ variant: "secondary", className: "px-1!" })}>
          Other
        </button>
      </div>
      {own && (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const total = timerSeconds(minutes, seconds);
            setBad(total === null);
            if (total !== null) start(total);
          }}
        >
          <div className="flex items-end gap-2">
            <Part id={`${id}-m`} label="Minutes" value={minutes} onChange={setMinutes} bad={bad} errorId={`${id}-bad`} />
            <Part id={`${id}-s`} label="Seconds" value={seconds} onChange={setSeconds} bad={bad} errorId={`${id}-bad`} />
            <button type="submit" disabled={pending} className={button()}>
              Start
            </button>
          </div>
          <p id={`${id}-bad`} role="alert" className="mt-2 text-sm font-semibold text-bad empty:hidden">
            {bad && "Pick a time from 5 seconds to 3 hours."}
          </p>
        </form>
      )}
      <p className="text-sm text-fg-3">It rings at zero, once someone has clicked on the projector&apos;s screen.</p>
    </>
  );
}

function Part({ id, label, value, onChange, bad, errorId }: { id: string; label: string; value: string; onChange: (v: string) => void; bad: boolean; errorId: string }) {
  return (
    <div className="min-w-0 flex-1">
      <label htmlFor={id} className={labelStyle}>
        {label}
      </label>
      <input id={id} value={value} onChange={(e) => onChange(e.target.value)} inputMode="numeric" autoComplete="off" maxLength={4} placeholder="0" aria-invalid={bad} aria-describedby={errorId} className={field} />
    </div>
  );
}

function Running({ timer, pending, act }: { timer: ProjectorTimer; pending: boolean; act: (action: TimerAction) => void }) {
  const left = useTimerLeft(timer);
  const over = left <= 0;
  const wide = button({ variant: "secondary", className: "px-2!" });
  const small = button({ variant: "ghost", size: "sm" });
  // The projector has dropped it by now; the next reply says so here too.
  const gone = left <= -TIMER_LINGER_MS;
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-3">
        <p role="timer" aria-label="Time left" className={`font-display text-5xl leading-none font-extrabold tabular-nums ${over ? "text-maize" : "text-fg"}`}>
          {timerText(left)}
        </p>
        <p role="status" className="text-sm font-semibold text-fg-2">
          {over ? "Time's up!" : timer.running ? "" : "Paused"}
        </p>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <button type="button" disabled={pending || over} onClick={() => act(timer.running ? "pause" : "resume")} className={wide}>
          {timer.running ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          {timer.running ? "Pause" : "Resume"}
        </button>
        <button type="button" disabled={pending || gone} onClick={() => act("add")} className={wide}>
          <Plus aria-hidden="true" />1 min
        </button>
        <button type="button" disabled={pending} onClick={() => act("stop")} className={wide}>
          <Square aria-hidden="true" />
          Stop
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={pending || gone} onClick={() => act(timer.big ? "corner" : "big")} className={small}>
          {timer.big ? <PictureInPicture2 aria-hidden="true" /> : <Expand aria-hidden="true" />}
          {timer.big ? "Move to the corner" : "Fill the screen"}
        </button>
        <button type="button" disabled={pending} onClick={() => act(timer.muted ? "unmute" : "mute")} className={small}>
          {timer.muted ? <BellOff aria-hidden="true" /> : <Bell aria-hidden="true" />}
          {timer.muted ? "Unmute" : "Mute"}
        </button>
      </div>
      <p className="text-sm text-fg-3">{timer.muted ? "Muted: no sound at zero." : "It rings at zero, once someone has clicked on the projector's screen."}</p>
    </>
  );
}
