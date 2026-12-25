"use client";

import { LockOpen, Shuffle, Swords } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import { ProjectorShell } from "@/components/present/ProjectorShell";
import { button } from "@/components/ui/styles";
import { attempt, CHECK_FIRST } from "@/lib/attempt";
import { shortName } from "@/lib/names";
import { loadClient } from "@/lib/supabase/client-lazy";
import { assignmentOf, fitNames, gridColumns, isReshuffle, parseOverview, teamLabel, textOn, type Team, type TeamsOverview } from "@/lib/teams";
import { useLiveTopics, useRefresh } from "@/lib/use-live-topics";
import { shuffleTeams, updateTeamSettings } from "@/app/(officer)/officer/actions";

const GAP = 12;
const REVEAL_MS = 1100;

/** Width × height of an element's content box (padding excluded), kept up to date. */
function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const box = entry.contentBoxSize?.[0];
      const width = box ? box.inlineSize : entry.contentRect.width;
      const height = box ? box.blockSize : entry.contentRect.height;
      setSize((s) => (Math.abs(s.width - width) < 0.5 && Math.abs(s.height - height) < 0.5 ? s : { width, height }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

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
  const [gridRef, area] = useSize<HTMLDivElement>();
  const cols = gridColumns(teams.length, area.width, area.height, GAP);
  const rows = Math.max(1, Math.ceil(teams.length / cols));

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

      <div ref={gridRef} className="relative mt-3 min-h-0 flex-1 sm:mt-5">
        {teams.length === 0 ? (
          <p className="mt-10 flex items-center justify-center gap-3 text-center text-lg text-fg-2 sm:text-3xl">
            <Swords aria-hidden="true" className="size-7 text-maize" />
            Set up teams on the event page.
          </p>
        ) : (
          <ul
            key={revealKey}
            aria-label="Teams"
            className="grid h-full w-full"
            style={{ gap: GAP, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}
          >
            {teams.map((t, i) => (
              <TeamCard key={t.id} team={t} index={i} />
            ))}
          </ul>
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

function TeamCard({ team, index }: { team: Team; index: number }) {
  const label = teamLabel(team.name);
  const names = team.members.map((m) => shortName(m)).sort((a, b) => a.localeCompare(b));
  const [bodyRef, body] = useSize<HTMLUListElement>();
  const longest = names.reduce((n, s) => Math.max(n, s.length), 5);
  const fit = fitNames(names.length, body.width, body.height, { max: 48, min: 8, charsPerName: longest });
  // The estimate is a guess about the font: if anything still doesn't fit
  // (cut off or wrapped out of the box), step down until it does.
  const [shrink, setShrink] = useState({ key: "", by: 0 });
  const key = `${names.join("|")}@${Math.round(body.width)}x${Math.round(body.height)}`;
  const by = shrink.key === key ? shrink.by : 0;
  const fontSize = Math.max(8, fit.fontSize - by);
  const columns = fit.columns;
  useLayoutEffect(() => {
    const ul = bodyRef.current;
    if (!ul || !body.width || fontSize <= 8) return;
    // Each name is an inline-block span, so its real width can be measured
    // (with text-overflow, the browser reports only the clipped width).
    const overflowing =
      ul.scrollHeight > ul.clientHeight + 1 ||
      [...ul.children].some((li) => {
        const name = li.firstElementChild as HTMLElement | null;
        return !!name && name.getBoundingClientRect().width > (li as HTMLElement).clientWidth + 0.5;
      });
    if (overflowing) setShrink({ key, by: by + 1 }); // ends: the font only gets smaller, down to 8px
  }, [bodyRef, body.width, fontSize, key, by]);
  return (
    <li
      aria-label={`${label}: ${names.length} ${names.length === 1 ? "member" : "members"}${team.max_size != null ? ` of ${team.max_size}` : ""}`}
      data-testid="team-card"
      className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border-2 [container-type:size]"
      style={{ borderColor: team.color, background: `color-mix(in srgb, ${team.color} 14%, #102c46)` }}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-1 sm:px-4 sm:py-1.5" style={{ backgroundColor: team.color, color: textOn(team.color) }}>
        {/* Narrow cards (16 teams on a phone) drop "Team ": "Red", "9"; sooner when a "12/20" badge shares the
            header. The card's aria-label has it all. */}
        <span aria-hidden="true" className="min-w-0 overflow-hidden whitespace-nowrap font-display font-extrabold" style={{ fontSize: "clamp(10px, min(13cqh, 9cqw), 44px)" }}>
          <span className="inline-block" data-team-name>
            <span className={team.max_size != null ? "@max-[15rem]:hidden" : "@max-[10rem]:hidden"}>Team </span>
            {label.replace(/^team\s+/i, "")}
          </span>
        </span>
        <span className="shrink-0 rounded-md bg-black/20 px-1.5 font-bold tabular-nums" style={{ fontSize: "clamp(10px, min(10cqh, 7cqw), 34px)" }} aria-hidden="true" data-team-size>
          {names.length}
          {/* "12/20"; the tiniest cards (16 teams on a phone) show just the count. */}
          {team.max_size != null && <span className="@max-[8rem]:hidden">/{team.max_size}</span>}
        </span>
      </div>
      {/* A grid, not CSS columns: columns overflow sideways unpredictably in a fixed-height box. */}
      <ul
        ref={bodyRef}
        aria-label={`${label} members`}
        className="grid min-h-0 flex-1 content-start overflow-hidden px-3 py-1.5 leading-[1.25] font-semibold text-fg sm:px-4 sm:py-2"
        style={{ fontSize, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, columnGap: fontSize }}
      >
        {names.map((n, i) => (
          <li key={`${n}-${i}`} className="overflow-hidden whitespace-nowrap motion-safe:animate-pop" style={{ animationDelay: `${Math.min(index * 60 + i * 35, 900)}ms` }}>
            <span className="inline-block">{n}</span>
          </li>
        ))}
        {names.length === 0 && <li className="text-fg-3">No one yet</li>}
      </ul>
    </li>
  );
}
