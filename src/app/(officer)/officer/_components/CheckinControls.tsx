"use client";

import { AlarmClockPlus, Lock, LockOpen } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { button } from "@/components/ui/styles";
import { attempt } from "@/lib/attempt";
import { isCheckinOpen } from "@/lib/checkin-state";
import { canExtend, extendedEnd, opensEarly } from "@/lib/event-times";
import { formatDateTime, formatTime } from "@/lib/time";
import { extendEvent, setCheckinOpen, type CheckinFlags } from "../actions";

/** `startsAt`: when the event starts, to ask before opening check-in long before it. */
export function useCheckinFlags(eventId: string, initial: CheckinFlags, startsAt?: string) {
  const [flags, setFlags] = useState(initial);
  const [now, setNow] = useState(() => Date.now());
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  // Re-evaluate every few seconds so auto-close at the end time shows up live.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);

  const isOpen = flags.state === "active" && isCheckinOpen(flags, now);
  const ended = now >= new Date(flags.ends_at).getTime();

  function run(action: () => ReturnType<typeof setCheckinOpen>) {
    setError(null);
    startTransition(async () => {
      const res = await attempt(action);
      if (res.error) setError(res.error);
      if (res.flags) setFlags(res.flags);
    });
  }
  const toggle = () => {
    const early = isOpen || !startsAt ? null : opensEarly(startsAt);
    if (early && !window.confirm(`This event starts in ${early} (${formatDateTime(startsAt!)}). Open check-in now? Anyone with the code can check in.`)) return;
    run(() => setCheckinOpen(eventId, !isOpen));
  };
  const extend = () => {
    if (ended && !window.confirm(`This event ended at ${formatTime(flags.ends_at)}. Keep it going until ${formatTime(extendedEnd(flags.ends_at))}?`)) return;
    run(() => extendEvent(eventId, flags.ends_at));
  };

  return { flags, setFlags, isOpen, ended, extendable: canExtend(flags.ends_at, now), pending, error, toggle, extend };
}

/** Why there's no check-in at all, or null for an event that's on. */
export const offText = (state: CheckinFlags["state"]) =>
  state === "cancelled" ? "This event is cancelled" : state === "archived" ? "This event is archived" : null;

export function statusText(flags: CheckinFlags, isOpen: boolean, ended: boolean) {
  if (!isOpen) return ended && flags.checkin_open ? "Closed (event ended)" : "Closed";
  return `Open · closes ${formatTime(ended && flags.checkin_reopened_until ? flags.checkin_reopened_until : flags.ends_at)}`;
}

export function StatusBadge({ isOpen, label }: { isOpen: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${
        isOpen ? "border-ok/50 bg-ok/10 text-ok" : "border-line bg-bg-2 text-fg-2"
      }`}
    >
      <span className={`size-2 rounded-full ${isOpen ? "animate-pulse bg-ok" : "bg-fg-3"}`} aria-hidden="true" />
      {label}
    </span>
  );
}

export function CheckinToggle({ eventId, initial, startsAt }: { eventId: string; initial: CheckinFlags; startsAt: string }) {
  return <CheckinToggleView {...useCheckinFlags(eventId, initial, startsAt)} />;
}

/** `withExtend`: also offer "Extend 30 min" around the event's end. */
export function CheckinToggleView({
  flags,
  isOpen,
  ended,
  extendable,
  pending,
  error,
  toggle,
  extend,
  withExtend = false,
}: ReturnType<typeof useCheckinFlags> & { withExtend?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span role="status">
        <StatusBadge isOpen={isOpen} label={statusText(flags, isOpen, ended)} />
      </span>
      <button
        type="button"
        onClick={toggle}
        disabled={pending}
        className={button({ variant: isOpen ? "secondary" : "primary", size: "sm" })}
      >
        {isOpen ? <Lock aria-hidden="true" /> : <LockOpen aria-hidden="true" />}
        {pending ? "Saving…" : isOpen ? "Close check-in" : ended ? "Reopen check-in" : "Open check-in"}
      </button>
      {withExtend && extendable && (
        <button type="button" onClick={extend} disabled={pending} className={button({ variant: "secondary", size: "sm" })}>
          <AlarmClockPlus aria-hidden="true" />
          Extend 30 min
        </button>
      )}
      {error && <span role="alert" className="text-sm font-semibold text-bad">{error}</span>}
    </div>
  );
}
