"use client";

import { LockOpen, Shuffle, Swords } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { ProjectorShell } from "@/components/present/ProjectorShell";
import { TeamGrid } from "@/components/present/TeamGrid";
import { button } from "@/components/ui/styles";
import { attempt, CHECK_FIRST } from "@/lib/attempt";
import { shortName } from "@/lib/names";
import { loadClient } from "@/lib/supabase/client-lazy";
import { assignmentOf, isReshuffle, parseOverview, type TeamsOverview } from "@/lib/teams";
import { useLiveTopics, useRefresh } from "@/lib/use-live-topics";
import { shuffleTeams, updateTeamSettings } from "@/app/(officer)/officer/actions";

const REVEAL_MS = 1100;

/**
 * Projector view: every team as a colored card with its members as
 * "First L." and a count, sized to fit one screen (laptop or phone). Live on
 * team:<event id> (officers). Never shows a link. Reshuffle (here or on the
 * event page) plays a short reveal.
 */
export function TeamsProjectorClient({ eventId, eventTitle, initial }: { eventId: string; eventTitle: string; initial: TeamsOverview }) {
  const [overview, setOverview] = useState(initial);
  const [revealKey, setRevealKey] = useState(0);
  const [revealing, setRevealing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const last = useRef(assignmentOf(initial));

  const reload = useRefresh(
    useCallback(async (isNewest) => {
      const supabase = await loadClient();
      const { data, error: readError } = await supabase.rpc("event_teams_overview", { p_event_id: eventId });
      if (readError || !isNewest()) return;
      const next = parseOverview(data);
      const assignment = assignmentOf(next);
      if (isReshuffle(last.current, assignment)) {
        setRevealing(true);
        setRevealKey((k) => k + 1);
      }
      last.current = assignment;
      setOverview(next);
    }, [eventId]),
  );
  useLiveTopics([`team:${eventId}`], () => void reload(), 10_000);

  useEffect(() => {
    if (!revealing) return;
    const t = setTimeout(() => setRevealing(false), REVEAL_MS);
    return () => clearTimeout(t);
  }, [revealing, revealKey]);

  // Keep the projector laptop's screen awake.
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    const request = () => navigator.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => {});
    void request();
    const onVisible = () => document.visibilityState === "visible" && void request();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release();
    };
  }, []);

  const run = (action: () => Promise<{ error?: string }>, lost?: string) => {
    setError(null);
    start(async () => {
      const r = await attempt(action, lost);
      if (r.error) setError(r.error);
      await reload();
    });
  };

  const { teams, settings } = overview;
  const total = teams.reduce((n, t) => n + t.members.length, 0);

  return (
    <ProjectorShell
      exitHref={`/officer/events/${eventId}?tab=teams`}
      actions={
        teams.length > 1 &&
        (settings.locked ? (
          // A draw locks the teams: unlock to draw again.
          <button
            type="button"
            aria-label="Unlock teams"
            title="Unlock teams (to reshuffle)"
            disabled={pending}
            onClick={() => run(() => updateTeamSettings(eventId, { locked: false }))}
            className={button({ variant: "secondary", size: "sm" })}
          >
            <LockOpen aria-hidden="true" />
            <span className="hidden sm:inline">Unlock teams</span>
          </button>
        ) : (
          <button
            type="button"
            aria-label="Reshuffle"
            disabled={pending}
            title="Reshuffle"
            onClick={() => {
              if (window.confirm("Reshuffle everyone into new random teams?")) run(() => shuffleTeams(eventId), CHECK_FIRST);
            }}
            className={button({ variant: "secondary", size: "sm" })}
          >
            <Shuffle aria-hidden="true" />
            <span className="hidden sm:inline">Reshuffle</span>
          </button>
        ))
      }
    >
      <div className="mt-1 flex shrink-0 items-end justify-between gap-3 sm:mt-4">
        <div className="min-w-0">
          <p className="truncate text-sm text-fg-2 sm:text-xl">{eventTitle}</p>
          <h1 className="text-2xl leading-tight text-maize sm:text-5xl">Teams</h1>
        </div>
        {teams.length > 0 && (
          <p className="shrink-0 text-sm font-semibold text-fg-2 tabular-nums sm:text-xl">
            {total} {total === 1 ? "player" : "players"} · {teams.length} teams
          </p>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-1 shrink-0 text-sm font-semibold text-bad">
          {error}
        </p>
      )}

      <div className="relative mt-3 min-h-0 flex-1 sm:mt-5">
        {teams.length === 0 ? (
          <p className="mt-10 flex items-center justify-center gap-3 text-center text-lg text-fg-2 sm:text-3xl">
            <Swords aria-hidden="true" className="size-7 text-maize" />
            Set up teams on the event page.
          </p>
        ) : (
          <TeamGrid
            key={revealKey}
            teams={teams.map((t) => ({ id: t.id, name: t.name, color: t.color, max_size: t.max_size, names: t.members.map((m) => shortName(m)) }))}
          />
        )}
        {revealing && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 hidden place-items-center bg-bg/70 motion-safe:grid">
            <p className="flex items-center gap-3 font-display text-3xl font-extrabold text-maize sm:text-6xl">
              <Shuffle className="size-10 animate-spin sm:size-16" />
              Shuffling…
            </p>
          </div>
        )}
      </div>
    </ProjectorShell>
  );
}
