"use client";

import { ChevronDown, Lock, UsersRound } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { button, card } from "@/components/ui/styles";
import { connectionMessage } from "@/lib/attempt";
import { watchAnswer } from "@/lib/no-answer";
import { loadClient } from "@/lib/supabase/client-lazy";
import { joinError, parseTeamsToJoin, teamLabel, type MyTeam, type TeamsToJoin, type TeamToJoin } from "@/lib/teams";
import { useLiveTopics, useRefresh } from "@/lib/use-live-topics";
import { TeamCard } from "./MyTeamCards";
import { onTeamsRead } from "./team-events-store";

/**
 * An event's team section, for a member checked in to the event: their team
 * card, and "Join a team" to pick one with room, switch or leave. Nothing
 * if the event has no teams. The database decides what's allowed
 * (join_event_team); this shows it. Live: team:<event id>.
 * `children` (the event's game servers) show while they aren't on a team, as on Play.
 * `pickerOnly` (Play): the page's own MyTeamCards shows the team and listens for
 * changes, so this leaves the card out and re-reads whenever that does (two
 * listeners on one topic would cut each other off).
 */
export function EventTeam({ eventId, pickerOnly = false, children }: { eventId: string; pickerOnly?: boolean; children?: React.ReactNode }) {
  const [data, setData] = useState<TeamsToJoin | null>(null);
  const [mine, setMine] = useState<MyTeam | null>(null);
  const [message, setMessage] = useState<{ bad: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const status = useRef<HTMLParagraphElement>(null);

  const reload = useRefresh(
    useCallback(async (isNewest) => {
      const supabase = await loadClient();
      const [teams, own] = await Promise.all([
        supabase.rpc("event_teams_to_join", { p_event_id: eventId }),
        supabase.rpc("my_event_teams"),
      ]);
      if (!isNewest() || teams.error || own.error) return;
      setData(parseTeamsToJoin(teams.data));
      setMine(((own.data ?? []) as MyTeam[]).find((r) => r.event_id === eventId && r.team_id) ?? null);
    }, [eventId]),
  );
  useLiveTopics(pickerOnly ? [] : [`event:${eventId}/team`], () => void reload(), 20_000, true);
  useEffect(() => (pickerOnly ? onTeamsRead(() => void reload()) : undefined), [pickerOnly, reload]);

  // The button that was tapped can be gone: focus the result, which also reads it out.
  useEffect(() => {
    if (message) status.current?.focus();
  }, [message]);

  function change(team: TeamToJoin | null) {
    setMessage(null);
    start(async () => {
      let problem: string | null = null;
      try {
        const supabase = await loadClient();
        const { error } = await watchAnswer(Promise.resolve(supabase.rpc("join_event_team", { p_event_id: eventId, p_team_id: team?.id ?? null })));
        // No code: the request never got an answer.
        if (error) problem = error.code ? joinError(error.hint) : "No connection. Try again.";
      } catch (e) {
        problem = connectionMessage(e);
      }
      await reload();
      setMessage(problem ? { bad: true, text: problem } : { bad: false, text: team ? `You're on ${teamLabel(team.name)}.` : "You left your team." });
    });
  }

  return (
    <div className="space-y-4 empty:hidden">
      {mine && !pickerOnly && <TeamCard row={mine} showEvent={false} />}
      {message && (
        <p ref={status} tabIndex={-1} className={`text-sm font-semibold outline-none ${message.bad ? "text-bad" : "text-ok"}`}>
          {message.text}
        </p>
      )}
      {data && data.teams.length > 0 && <Picker data={data} pending={pending} onPick={change} />}
      {!mine && children}
    </div>
  );
}

function Picker({ data, pending, onPick }: { data: TeamsToJoin; pending: boolean; onPick: (team: TeamToJoin | null) => void }) {
  const on = data.team_id;
  const [leaving, setLeaving] = useState(false);
  const headingId = useId();
  if (data.blocked === "ended" || data.blocked === "officers_out") return null;
  if (data.blocked) {
    return (
      <p className="flex items-center gap-2 rounded-xl border border-line/70 bg-bg-2/60 px-4 py-3 text-sm text-fg-2">
        <Lock aria-hidden="true" className="size-4 shrink-0 text-maize" />
        {joinError(data.blocked)}
      </p>
    );
  }

  const list = (
    <>
      <ul className="mt-3 space-y-2" aria-label="Teams to join">
        {data.teams.map((t) => (
          <li key={t.id} className="flex min-h-14 items-center gap-3 rounded-xl border border-line/70 bg-bg-2/40 py-1.5 pr-2 pl-4">
            <span aria-hidden="true" className="size-4 shrink-0 rounded-full" style={{ backgroundColor: t.color }} />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold text-fg">{teamLabel(t.name)}</span>
              <span className="block text-sm text-fg-3 tabular-nums">
                {t.max_size == null ? `${t.size} ${t.size === 1 ? "person" : "people"}` : `${t.size} of ${t.max_size} spots taken`}
              </span>
            </span>
            {t.id === on ? (
              <span className="px-3 text-sm font-semibold text-ok">Your team</span>
            ) : t.blocked ? (
              <span className="px-3 text-sm font-semibold text-fg-3">{t.blocked === "full" ? "Full" : "Has an officer"}</span>
            ) : (
              <button type="button" disabled={pending} onClick={() => onPick(t)} className={button({ variant: on ? "secondary" : "primary", size: "sm" })}>
                {on ? "Switch" : "Join"}
                <span className="sr-only"> {on ? "to " : ""}{teamLabel(t.name)}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
      {on && (
        <button type="button" disabled={pending} onClick={() => setLeaving(true)} className={button({ variant: "ghost", size: "sm", className: "mt-2" })}>
          Leave my team
        </button>
      )}
      <ConfirmDialog
        open={leaving}
        title={`Leave ${teamLabel(data.teams.find((t) => t.id === on)?.name ?? "your team")}?`}
        onCancel={() => setLeaving(false)}
        actions={
          <>
            <button type="button" onClick={() => setLeaving(false)} className={button({ variant: "secondary" })}>
              Stay
            </button>
            <button
              type="button"
              onClick={() => {
                setLeaving(false);
                onPick(null);
              }}
              className={button({ variant: "danger" })}
            >
              Leave team
            </button>
          </>
        }
      >
        <p>Someone else can take your spot, and you won&apos;t see your team&apos;s server link.</p>
      </ConfirmDialog>
    </>
  );

  if (on) {
    return (
      <details className={`${card} group px-4 py-2`}>
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between font-semibold text-fg [&::-webkit-details-marker]:hidden">
          Switch or leave team
          <ChevronDown aria-hidden="true" className="size-5 text-fg-3 transition-transform group-open:rotate-180" />
        </summary>
        <div className="pb-2">{list}</div>
      </details>
    );
  }
  return (
    <section aria-labelledby={headingId} className={`${card} p-4 sm:p-5`}>
      <h3 id={headingId} className="flex items-center gap-2 text-lg text-fg">
        <UsersRound aria-hidden="true" className="size-5 text-maize" />
        Join a team
      </h3>
      <p className="mt-1 text-sm text-fg-2">Optional. Pick any team with room. You can switch or leave while the event is on.</p>
      {list}
    </section>
  );
}
