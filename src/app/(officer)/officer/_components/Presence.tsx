"use client";

import { Hand, Square, UserX, X } from "lucide-react";
import { createContext, useContext, useEffect, useState, useTransition, type ReactNode } from "react";
import { button, field } from "@/components/ui/styles";
import { attempt } from "@/lib/attempt";
import { clock, ROLL_CALL_DEFAULT, ROLL_CALL_MINUTES, type PresenceOverview } from "@/lib/presence";
import { usePanel } from "@/lib/read-panel";
import { useLiveTopics } from "@/lib/use-live-topics";
import { ShowOnProjector } from "./Projector";
import { clearRollCall, endRollCall, markNoAnswerLeft, setPresence, startRollCall } from "../actions";

type Presence = PresenceOverview & { eventId: string; reload: () => Promise<void> };
const PresenceContext = createContext<Presence | null>(null);

/** Who is still at the event, live, for the Teams tab and the attendance list. */
export function PresenceProvider({ eventId, initial, children }: { eventId: string; initial: PresenceOverview; children: ReactNode }) {
  const [presence, setData] = useState(initial);
  // The page was read again (someone checked in): take its newer answer, so they have Here / Left right away.
  const [read, setRead] = useState(initial);
  if (read !== initial) {
    setRead(initial);
    setData(initial);
  }
  const reload = usePanel("presence", eventId, setData);
  useLiveTopics([`presence:${eventId}`, `rollcall:${eventId}`], () => void reload());
  return <PresenceContext value={{ ...presence, eventId, reload }}>{children}</PresenceContext>;
}

export function usePresence(): Presence {
  const presence = useContext(PresenceContext);
  if (!presence) throw new Error("Use inside PresenceProvider");
  return presence;
}

/**
 * Here / Left for one person. Checked in and nobody has said otherwise counts
 * as here; after a roll call, someone who hasn't answered is neither. Tapping a
 * mark that's on undoes it.
 */
export function PresenceButtons({ userId, name, onChanged }: { userId: string; name: string; onChanged?: () => Promise<void> }) {
  const { eventId, states, reload } = usePresence();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const state = states[userId];
  if (!state) return null; // deleted account, or not loaded yet

  const set = (status: "here" | "left") => {
    if (status === "here" && state === "unknown") return; // already counts as here
    setError(null);
    start(async () => {
      const res = await attempt(() => setPresence(eventId, userId, state === status ? null : status));
      if (res.error) setError(res.error);
      await Promise.all([reload(), onChanged?.()]);
    });
  };
  const option = (status: "here" | "left", label: string) => {
    const on = state === status || (status === "here" && state === "unknown");
    return (
      <button
        type="button"
        aria-label={`${label}: ${name}`}
        aria-pressed={on}
        disabled={pending}
        onClick={() => set(status)}
        className={`min-h-11 px-3 text-sm font-semibold transition-colors disabled:opacity-60 ${
          on ? (status === "here" ? "bg-ok/15 text-ok" : "bg-bad/25 text-fg") : "text-fg-2 hover:bg-white/[0.05] hover:text-fg"
        }`}
      >
        {label}
      </button>
    );
  };
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <span className="inline-flex divide-x divide-fg-3/70 overflow-hidden rounded-[10px] border border-fg-3/70">
        {option("here", "Here")}
        {option("left", "Left")}
      </span>
      {(state === "waiting" || state === "no_answer") && (
        <span className={`text-xs font-semibold ${state === "waiting" ? "text-fg-2" : "text-maize"}`}>{state === "waiting" ? "Waiting for an answer" : "No answer"}</span>
      )}
      {error && (
        <span role="alert" className="text-xs font-semibold text-bad">
          {error}
        </span>
      )}
    </span>
  );
}

/** "12 here / 15 checked in" and the roll call, at the top of the Teams tab. */
export function RollCallControl({ onChanged, inRemote = false }: { onChanged: () => Promise<void>; inRemote?: boolean }) {
  const { eventId, checked_in, here, answered, roll_call: rollCall, states, reload } = usePresence();
  const [minutes, setMinutes] = useState<number>(ROLL_CALL_DEFAULT);
  const [message, setMessage] = useState<{ bad: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const running = rollCall?.running ?? false;
  const all = Object.values(states);
  const missing = all.filter((s) => s === "no_answer").length;
  const waiting = all.filter((s) => s === "waiting").length;

  function run(action: () => Promise<{ error?: string }>, ok?: string) {
    setMessage(null);
    start(async () => {
      const res = await attempt(action);
      if (res.error) setMessage({ bad: true, text: res.error });
      else if (ok) setMessage({ bad: false, text: ok });
      await Promise.all([reload(), onChanged()]);
    });
  }
  const startForm = (label: string, variant: "primary" | "secondary") => (
    <div className="flex flex-wrap items-end gap-3">
      <div>
        <select aria-label="Runs for" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} className={`${field} w-32`}>
          {ROLL_CALL_MINUTES.map((m) => (
            <option key={m} value={m}>
              {m} {m === 1 ? "minute" : "minutes"}
            </option>
          ))}
        </select>
      </div>
      <button type="button" disabled={pending} onClick={() => run(() => startRollCall(eventId, minutes))} className={button({ variant })}>
        <Hand aria-hidden="true" />
        {label}
      </button>
    </div>
  );

  return (
    <section aria-labelledby={`${eventId}-here`} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line/70 bg-bg-2/50 p-4">
      <h3 id={`${eventId}-here`} data-testid="here-count" className="text-lg text-fg tabular-nums">
        {here} here / {checked_in} checked in
      </h3>
      {rollCall && !inRemote && <ShowOnProjector view="roll_call" name="roll call" />}
      {running ? (
        <div className="w-full space-y-3">
          <p className="text-fg" data-testid="roll-call-count">
            <span className="font-display text-3xl font-extrabold text-maize tabular-nums">{answered}</span> answered, {waiting} to go
            <span className="text-fg-2">
              {" "}
              · <Countdown key={rollCall!.ends_in} seconds={rollCall!.ends_in} onDone={() => void reload()} /> left
            </span>
          </p>
          <button type="button" disabled={pending} onClick={() => run(() => endRollCall(eventId))} className={button()}>
            <Square aria-hidden="true" />
            End roll call
          </button>
        </div>
      ) : rollCall ? (
        <div className="w-full space-y-3">
          <p className="text-sm text-fg-2" data-testid="roll-call-result">
            <strong className="font-semibold text-fg">Roll call done.</strong> Draws, reshuffles and auto-assign use only people who answered, were
            marked here or checked in after it started.
            {missing > 0 && ` ${missing} didn't answer.`}
          </p>
          <div className="flex flex-wrap items-end gap-3">
            {missing > 0 && (
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  if (window.confirm(`Mark ${missing} ${missing === 1 ? "person" : "people"} who didn't answer as left? They come off their teams and out of raffle draws. You can undo each one.`))
                    run(() => markNoAnswerLeft(eventId), "Marked as left.");
                }}
                className={button({ variant: "secondary" })}
              >
                <UserX aria-hidden="true" />
                Mark {missing} as left
              </button>
            )}
            {startForm("Roll call again", "secondary")}
            <button type="button" disabled={pending} onClick={() => run(() => clearRollCall(eventId), "Roll call cleared.")} className={button({ variant: "ghost" })}>
              <X aria-hidden="true" />
              Clear roll call
            </button>
          </div>
        </div>
      ) : (
        startForm("Roll call", "secondary")
      )}
      <div aria-live="polite" className={message ? "w-full" : "contents"}>
        {message && (
          <p role={message.bad ? "alert" : "status"} className={`text-sm font-semibold ${message.bad ? "text-bad" : "text-ok"}`}>
            {message.text}
          </p>
        )}
      </div>
    </section>
  );
}

/** Counts down from what the database said was left (never this device's clock). */
function Countdown({ seconds, onDone }: { seconds: number; onDone: () => void }) {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    const until = performance.now() + seconds * 1000;
    const t = setInterval(() => {
      const now = (until - performance.now()) / 1000;
      setLeft(Math.max(0, now));
      if (now <= -0.5) {
        clearInterval(t);
        onDone();
      }
    }, 500);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one countdown per reading
  }, [seconds]);
  return <span className="tabular-nums">{clock(left)}</span>;
}
