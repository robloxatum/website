"use client";

import { Check, Copy, MonitorUp, Play, Square } from "lucide-react";
import { useCallback, useEffect, useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { button, card, field, label as labelClass } from "@/components/ui/styles";
import { attempt } from "@/lib/attempt";
import { sanitizeLabel } from "@/lib/flyer-links";
import { loadClient } from "@/lib/supabase/client-lazy";
import { signUps, tableUrl, type TablingSession } from "@/lib/tabling";
import { formatDateYearIfOld, formatTime } from "@/lib/time";
import { endTabling, startTabling } from "./actions";

const POLL_MS = 5000;

export function Tabling({ initial, base }: { initial: TablingSession[]; base: string }) {
  const [sessions, setSessions] = useState(initial);
  const [stale, setStale] = useState(false);
  const running = sessions.filter((s) => !s.ended_at);
  const past = sessions.filter((s) => s.ended_at);

  const reload = useCallback(async () => {
    try {
      const supabase = await loadClient();
      const { data, error } = await supabase.rpc("tabling_sessions");
      if (error) throw error;
      setSessions(data as TablingSession[]);
      setStale(false);
    } catch {
      setStale(true); // Keep the last count; the next one asks again.
    }
  }, []);

  // While this page is on screen: other officers start and end sessions too.
  useEffect(() => {
    const ask = () => document.visibilityState === "visible" && void reload();
    const timer = setInterval(ask, POLL_MS);
    document.addEventListener("visibilitychange", ask);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [reload]);

  return (
    <div className="space-y-6">
      {stale && running.length > 0 && (
        <p role="status" className="text-sm font-semibold text-warn">
          Connection lost. The count may be behind; trying again.
        </p>
      )}
      {running.map((s) => (
        <Running key={s.id} session={s} base={base} onEnded={reload} />
      ))}
      <Start another={running.length > 0} onStarted={reload} />
      <section aria-labelledby="past-title">
        <h2 id="past-title" className="mb-3 text-xl text-fg">
          Past sessions
        </h2>
        {past.length ? (
          <ul className={`${card} divide-y divide-line/50`}>
            {past.map((s) => (
              <li key={s.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3">
                <div className="min-w-0">
                  <p className="font-semibold break-all text-fg">{s.label}</p>
                  <p className="text-sm text-fg-3">
                    {formatDateYearIfOld(s.started_at)}, {formatTime(s.started_at)} to {formatTime(s.ended_at!)}
                  </p>
                </div>
                <p className="font-semibold text-fg-2">{signUps(s)}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className={`${card} p-5 text-fg-2`}>None yet.</p>
        )}
      </section>
    </div>
  );
}

function Running({ session: s, base, onEnded }: { session: TablingSession; base: string; onEnded: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const url = tableUrl(base, s.label);
  return (
    <section aria-labelledby={`s-${s.id}`} className={`${card} border-ok/50 p-5 sm:p-6`}>
      <p className="text-sm font-semibold text-ok">Running since {formatTime(s.started_at)}</p>
      <h2 id={`s-${s.id}`} className="mt-1 text-xl break-all text-fg">
        {s.label}
      </h2>
      <p role="status" className="mt-4 flex items-baseline gap-3">
        <span className="font-display text-7xl leading-none font-extrabold text-maize tabular-nums">{s.joined}</span>
        <span className="text-lg font-semibold text-fg">{s.joined === 1 ? "sign-up" : "sign-ups"}</span>
      </p>
      <p className="mt-2 text-sm text-fg-2">Only officers see this count. It goes up when someone finishes signing up.</p>

      <div className="mt-5 border-t border-line/50 pt-5">
        <p className={labelClass}>The big screen: open this on the laptop at your table. No need to sign in there.</p>
        <p className="rounded-[10px] border border-line/60 bg-bg-2 px-4 py-3 font-mono text-sm break-all text-fg">{url.replace(/^https?:\/\//, "")}</p>
      </div>
      <div className="mt-4 flex flex-wrap gap-3">
        <a href={url} target="_blank" rel="noreferrer" className={button({ className: "max-sm:w-full" })}>
          <MonitorUp aria-hidden="true" />
          Open the big screen
        </a>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            } catch {
              setError("Couldn't copy it. Select the address above instead.");
            }
          }}
          className={button({ variant: "secondary", className: "max-sm:w-full" })}
        >
          {copied ? <Check aria-hidden="true" className="text-ok" /> : <Copy aria-hidden="true" />}
          {copied ? "Copied" : "Copy the address"}
        </button>
        <button type="button" onClick={() => setAsking(true)} className={button({ variant: "secondary", className: "max-sm:w-full" })}>
          <Square aria-hidden="true" />
          End session
        </button>
      </div>
      {error && !asking && (
        <p role="alert" className="mt-3 text-sm font-semibold text-bad">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={asking}
        title="End this session?"
        onCancel={() => setAsking(false)}
        error={error}
        actions={
          <>
            <button type="button" onClick={() => setAsking(false)} className={button({ variant: "secondary" })}>
              Keep it running
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await attempt(() => endTabling(s.id));
                  setError(r.error ?? null);
                  if (!r.error) await onEnded();
                })
              }
              className={button()}
            >
              {pending ? "Ending…" : "End session"}
            </button>
          </>
        }
      >
        <p>Sign-ups still count for 30 minutes, for people who already scanned. Then close the page on the laptop.</p>
      </ConfirmDialog>
    </section>
  );
}

function Start({ another, onStarted }: { another: boolean; onStarted: () => Promise<void> }) {
  const [raw, setRaw] = useState("");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const label = sanitizeLabel(raw);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await attempt(() => startTabling(label));
          setError(r.error ?? null);
          if (r.error) return;
          setRaw("");
          await onStarted();
        });
      }}
      className={`${card} p-5 sm:p-6`}
    >
      <h2 className="text-xl text-fg">{another ? "Start another table" : "Start a session"}</h2>
      <label htmlFor="tabling-label" className={`${labelClass} mt-4`}>
        Label
      </label>
      <input
        id="tabling-label"
        value={raw}
        onChange={(e) => setRaw(e.target.value)}
        maxLength={60}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="e.g. winterfest-27"
        aria-describedby="tabling-help"
        className={field}
      />
      <p id="tabling-help" className="mt-1.5 text-sm text-fg-2">
        Use a new one each time: a flyer with the same label would count here too.
        {label && label !== raw && (
          <>
            {" "}
            It&apos;ll be <strong className="break-all text-fg">{label}</strong>.
          </>
        )}
      </p>
      {error && (
        <p role="alert" className="mt-3 text-sm font-semibold text-bad">
          {error}
        </p>
      )}
      <button type="submit" disabled={pending || !label} className={button({ variant: another ? "secondary" : "primary", className: "mt-4 max-sm:w-full" })}>
        <Play aria-hidden="true" />
        {pending ? "Starting…" : "Start"}
      </button>
    </form>
  );
}
