"use client";

import { Gamepad2, Hourglass, Users } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { CopyLinkButton, PhoneLinkHint, RejoinHint } from "@/components/events/CopyLinkButton";
import { loadClient } from "@/lib/supabase/client-lazy";
import { CHECKED_IN_EVENT, teamLabel, textOn, type MyTeam } from "@/lib/teams";
import { useLiveTopics, useRefresh } from "@/lib/use-live-topics";
import { publishTeamEvents } from "./team-events-store";

/**
 * The member's own team at each event they're checked in to. Live: an EMPTY
 * "changed" on team:<event id> (officers and checked-in members may listen),
 * then a re-read of my_event_teams(), which only ever returns the caller's own
 * team: its name, color, teammates as "First L." and (while the event is
 * live) its link. Also re-reads right after a check-in on this page.
 */
export function MyTeamCards({ eventIds, className = "" }: { eventIds: string[]; className?: string }) {
  const [rows, setRows] = useState<MyTeam[]>([]);

  const reload = useRefresh(
    useCallback(async (isNewest) => {
      const supabase = await loadClient();
      const { data, error } = await supabase.rpc("my_event_teams");
      if (!error && Array.isArray(data) && isNewest()) {
        const next = data as MyTeam[];
        setRows(next);
        // Play hides an event's Game servers card while you're on a team there.
        publishTeamEvents(next.filter((r) => r.team_id).map((r) => r.event_id));
      }
    }, []),
  );
  useEffect(() => () => publishTeamEvents(null), []);

  // Listen on every event they're checked in to (a team can be assigned any time).
  const topics = [...new Set([...eventIds, ...rows.map((r) => r.event_id)])].map((id) => `team:${id}`);
  useLiveTopics(topics, () => void reload(), 20_000, true);

  useEffect(() => {
    const onCheckedIn = () => void reload();
    window.addEventListener(CHECKED_IN_EVENT, onCheckedIn);
    return () => window.removeEventListener(CHECKED_IN_EVENT, onCheckedIn);
  }, [reload]);

  const mine = rows.filter((r) => r.team_id && r.team_name && r.team_color);
  if (!mine.length) return null;
  return (
    <div className={`space-y-4 ${className}`} aria-live="polite">
      {mine.map((r) => (
        <TeamCard key={r.event_id} row={r} showEvent={rows.length > 1} />
      ))}
    </div>
  );
}

export function TeamCard({ row, showEvent }: { row: MyTeam; showEvent: boolean }) {
  const color = row.team_color!;
  const label = teamLabel(row.team_name!);
  const chip = { backgroundColor: color, color: textOn(color) };
  const teammates = row.teammates ?? [];
  return (
    <section
      aria-label={`Your team: ${label}`}
      data-testid="my-team"
      className="relative space-y-4 overflow-hidden rounded-2xl border-2 bg-surface p-5 shadow-card motion-safe:animate-pop"
      style={{ borderColor: color }}
    >
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 opacity-25" style={{ background: `radial-gradient(circle at 100% 0%, ${color}, transparent 60%)` }} />
      <div className="relative space-y-4">
        <div>
          {showEvent && <p className="text-sm font-semibold text-fg-2">{row.event_title}</p>}
          <h2 className="font-display text-2xl leading-snug font-extrabold text-fg sm:text-3xl">
            You&apos;re on{" "}
            <span className="inline-block rounded-lg px-2 py-0.5 whitespace-nowrap" style={chip}>
              {label}
            </span>
          </h2>
        </div>

        <div>
          <p className="flex items-center gap-1.5 text-sm font-semibold text-fg-2">
            <Users aria-hidden="true" className="size-4" />
            {teammates.length ? `Your teammates (${teammates.length})` : "Your teammates"}
          </p>
          {teammates.length ? (
            <ul className="mt-2 flex flex-wrap gap-2" aria-label="Your teammates">
              {teammates.map((name, i) => (
                <li key={`${name}-${i}`} className="rounded-full border border-line bg-bg-2/70 px-3 py-1 text-sm font-semibold text-fg">
                  {name}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-sm text-fg-3">Nobody else yet. Teammates show up here as they&apos;re added.</p>
          )}
        </div>

        {row.url ? (
          <div className="space-y-2">
            <div className="flex flex-col items-stretch gap-2 sm:flex-row">
              <a
                href={row.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-16 items-center justify-center gap-2.5 rounded-xl px-6 font-display text-xl sm:flex-1 font-extrabold shadow-lift transition-[filter,transform] hover:brightness-110 active:translate-y-px"
                style={chip}
              >
                <Gamepad2 aria-hidden="true" className="size-6" />
                Join your server
                <span className="sr-only">(opens in a new tab)</span>
              </a>
              <CopyLinkButton url={row.url} name={label} />
            </div>
            <RejoinHint host={row.host ?? null} />
            <PhoneLinkHint />
            <p className="text-center text-xs text-fg-3">Opens Roblox. This link is only for {label}.</p>
          </div>
        ) : (
          <p className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-line bg-bg-2/60 px-4 py-3 text-sm font-semibold text-fg-2">
            <Hourglass aria-hidden="true" className="size-4 animate-pulse text-maize" />
            Your server link is coming
          </p>
        )}
      </div>
    </section>
  );
}
