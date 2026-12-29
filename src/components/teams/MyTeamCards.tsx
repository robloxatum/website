"use client";

import { Gamepad2, Hourglass, Users } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { CopyLinkButton, PhoneLinkHint, RejoinHint } from "@/components/events/CopyLinkButton";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { loadClient } from "@/lib/supabase/client-lazy";
import { CHECKED_IN_EVENT, teamLabel, textOn, type MyTeam } from "@/lib/teams";
import { useLiveTopics, useRefresh } from "@/lib/use-live-topics";
import { publishTeamEvents, teamsRead } from "./team-events-store";

/**
 * The member's own team at each event they're checked in to. Live: an EMPTY
 * "team" on event:<event id> (officers and checked-in members may listen),
 * then a re-read of my_event_teams(), which only ever returns the caller's own
 * team: its name, color, teammates as "First L." and (while the event is
 * live) its link. Also re-reads right after a check-in on this page.
 * `initial` is what the server read, without the links (null: it couldn't), so
 * the card is there even in a browser that can't reach the database.
 */
export function MyTeamCards({ eventIds, initial, className = "" }: { eventIds: string[]; initial: MyTeam[] | null; className?: string }) {
  const [rows, setRows] = useState<MyTeam[]>(initial ?? []);
  // Read here at least once: only then are the links known.
  const [read, setRead] = useState(false);
  // Reads in a row that failed.
  const [fails, setFails] = useState(0);

  const reload = useRefresh(
    useCallback(async (isNewest) => {
      const { data, error } = await loadClient()
        .then((supabase) => supabase.rpc("my_event_teams"))
        .catch((e: unknown) => ({ data: null, error: e }));
      if (!isNewest()) return;
      if (error || !Array.isArray(data)) setFails((n) => n + 1);
      else {
        const next = data as MyTeam[];
        setFails(0);
        setRead(true);
        setRows(next);
        // Play hides an event's Game servers card while you're on a team there.
        publishTeamEvents(next.filter((r) => r.team_id).map((r) => r.event_id));
        teamsRead();
      }
    }, []),
  );
  useEffect(() => () => publishTeamEvents(null), []);

  // Listen on every event they're checked in to (a team can be assigned any time).
  const topics = [...new Set([...eventIds, ...rows.map((r) => r.event_id)])].map((id) => `event:${id}/team`);
  useLiveTopics(topics, () => void reload(), 20_000, true);

  useEffect(() => {
    let again: ReturnType<typeof setTimeout>;
    const onCheckedIn = () => {
      void reload();
      // In a rush, auto-assign places them just after the check-in, without a message.
      clearTimeout(again);
      again = setTimeout(() => void reload(), 3000);
    };
    window.addEventListener(CHECKED_IN_EVENT, onCheckedIn);
    return () => {
      clearTimeout(again);
      window.removeEventListener(CHECKED_IN_EVENT, onCheckedIn);
    };
  }, [reload]);

  const mine = rows.filter((r) => r.team_id && r.team_name && r.team_color);
  // Once is a hiccup if it was read before; the next read is seconds away.
  const failed = fails >= (read ? 2 : 1);
  if (!mine.length) return failed && !read && !initial && eventIds.length > 0 ? <LoadFailed className={className} /> : null;
  return (
    <div className={`space-y-4 ${className}`} aria-live="polite">
      {mine.map((r) => (
        <TeamCard key={r.event_id} row={r} showEvent={rows.length > 1} link={read ? "known" : failed ? "failed" : "loading"} />
      ))}
      {failed && read && <p className="text-center text-sm text-fg-2">Not updating right now. Reload if your team or link looks old.</p>}
    </div>
  );
}

/** `link`: whether row.url has been read yet (no link yet and "couldn't find out" are different things). */
export function TeamCard({ row, showEvent, link = "known" }: { row: MyTeam; showEvent: boolean; link?: "known" | "loading" | "failed" }) {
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
        ) : link === "failed" ? (
          <LoadFailed />
        ) : (
          <p className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-line bg-bg-2/60 px-4 py-3 text-sm font-semibold text-fg-2">
            <Hourglass aria-hidden="true" className="size-4 animate-pulse text-maize" />
            {link === "loading" ? "Loading your server link…" : "Your server link is coming"}
          </p>
        )}
      </div>
    </section>
  );
}
