"use client";

import { Check, ChevronDown, ChevronRight, Link2, Lock, LockOpen, MonitorPlay, Pencil, Search, Shuffle, Swords, Trash2, TriangleAlert, UserPlus, UsersRound, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { button, card, field, label as labelStyle, switchInput } from "@/components/ui/styles";
import { GAME_LINK_MAX, SERVER_HOST_MAX } from "@/lib/game-links";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { attempt, CHECK_FIRST } from "@/lib/attempt";
import { officerName } from "@/lib/names";
import { usePanel } from "@/lib/read-panel";
import {
  dontFitText,
  fullTeamQuestion,
  isTeamFull,
  TEAM_MAX_SIZE,
  TEAM_NAME_MAX,
  teamLabel,
  teamSizeText,
  TEAMS_MAX,
  TEAMS_MIN,
  type Team,
  type TeamPerson,
  type TeamsOverview,
} from "@/lib/teams";
import { useFocusBack } from "@/lib/use-focus-back";
import { atEvent } from "@/lib/presence";
import { ShowOnProjector } from "./Projector";
import { PresenceButtons, RollCallControl, usePresence } from "./Presence";
import { SectionIntro } from "./SectionIntro";
import { useLiveTopics } from "@/lib/use-live-topics";
import {
  assignNewcomers,
  deleteTeams,
  moveTeamMember,
  ownerAddToTeam,
  renameTeam,
  searchMembersForAttendance,
  setTeamCount,
  setTeamMax,
  setTeamServer,
  shuffleTeams,
  updateTeamSettings,
  type MemberMatch,
} from "../actions";

type Result = Promise<{ error?: string }>;
type Message = { tone: "ok" | "bad"; text: string; undo?: () => void } | null;

const COUNTS = Array.from({ length: TEAMS_MAX - TEAMS_MIN + 1 }, (_, i) => i + TEAMS_MIN);

/**
 * Teams on the officer event page: choose how many, randomly assign everyone
 * checked in (balanced; the database does the random draw), reshuffle, lock,
 * place newcomers (by hand or automatically on check-in), move people, set
 * each team's private server link and size limit ("12/20"), and (owner) add
 * someone who isn't checked in straight onto a team. Assignment never goes
 * over a limit ("N people don't fit"); moving someone into a full team asks
 * "Move anyway?". Updates live (team:<event id>).
 *
 * Each team is folded to one line (name and size) so the whole tab fits a
 * phone; tapping a person opens a dialog to move them or mark them left.
 */
export function TeamsPanel({ eventId, eventTitle, initial, isOwner }: { eventId: string; eventTitle: string; initial: TeamsOverview; isOwner: boolean }) {
  const [overview, setOverview] = useState(initial);
  const [message, setMessage] = useState<Message>(null);
  const [pending, start] = useTransition();
  const panel = useRef<HTMLDivElement>(null);
  const [openTeams, setOpenTeams] = useState<ReadonlySet<string>>(() => new Set());
  // Whose dialog is open. Looked up again after every read, so it follows them if another officer moves them.
  const [picked, setPicked] = useState<string | null>(null);

  const reload = usePanel("teams", eventId, setOverview);
  useLiveTopics([`team:${eventId}`], () => void reload());

  /** Runs an action, shows its error (or `ok`), then re-reads. */
  function run(action: () => Result, ok?: string | ((r: Awaited<Result>) => string | undefined), lost?: string) {
    setMessage(null);
    start(async () => {
      const result = await attempt(action, lost);
      if (result.error) setMessage({ tone: "bad", text: result.error });
      else {
        const text = typeof ok === "function" ? ok(result) : ok;
        if (text) setMessage({ tone: "ok", text });
      }
      await Promise.all([reload(), reloadPresence()]);
    });
  }

  const { teams, settings, unassigned, dont_fit: dontFit } = overview;

  /** Move someone (or take them off, teamId null); into a full team only after "Move anyway?". Then says so, with Undo. */
  function moveTo(userId: string, teamId: string | null) {
    const target = teams.find((t) => t.id === teamId);
    const from = teams.find((t) => t.members.some((m) => m.user_id === userId)) ?? null;
    const person = (from?.members ?? unassigned).find((p) => p.user_id === userId);
    const name = person ? officerName(person) : "They";
    let override = false;
    if (target && target !== from && isTeamFull(target)) {
      if (!window.confirm(fullTeamQuestion(target))) return;
      override = true;
    }
    setMessage(null);
    start(async () => {
      let result = await attempt(() => moveTeamMember(eventId, userId, teamId, override));
      // It filled up since this page last updated: ask now.
      if (result.full && target) {
        if (!window.confirm(`${result.error ?? `${target.name} is full`}. Move anyway?`)) return void (await reload());
        result = await attempt(() => moveTeamMember(eventId, userId, teamId, true));
      }
      if (result.error) setMessage({ tone: "bad", text: result.error });
      else {
        // Back where they were, even if that team is at its limit.
        const undo = () => run(() => moveTeamMember(eventId, userId, from?.id ?? null, true), from ? `${name} is back on ${teamLabel(from.name)}.` : `${name} isn't on a team.`);
        setMessage({ tone: "ok", text: target ? `${name} moved to ${teamLabel(target.name)}.` : `${name} isn't on a team now.`, undo });
      }
      await reload();
    });
  }

  /** Focus goes back to the person's row; if that moved with them, to the panel rather than the top of the page. */
  function closePerson() {
    setPicked(null);
    requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) panel.current?.focus({ preventScroll: true });
    });
  }

  const assigned = teams.reduce((n, t) => n + t.members.length, 0);
  const { states, roll_call: rollCall, reload: reloadPresence } = usePresence();
  const running = rollCall?.running ?? false;
  const present = unassigned.filter((p) => atEvent(states[p.user_id]));
  const noAnswer = unassigned.filter((p) => states[p.user_id] === "no_answer");
  const left = unassigned.filter((p) => states[p.user_id] === "left");
  const newcomers = present.filter((p) => settings.include_officers || !p.is_officer);

  // Folded once teams are drawn, until someone opens or closes them.
  const [options, setOptions] = useState<boolean | null>(null);
  const showOptions = options ?? assigned === 0;

  const allOpen = teams.length > 0 && teams.every((t) => openTeams.has(t.id));
  const pickedTeam = teams.find((t) => t.members.some((p) => p.user_id === picked)) ?? null;
  const pickedPerson = (pickedTeam?.members ?? unassigned).find((p) => p.user_id === picked) ?? null;

  return (
    <section aria-labelledby="teams-title">
      <h2 id="teams-title" className="mb-1 flex items-center gap-2.5 text-xl text-fg">
        <Swords aria-hidden="true" className="size-6 text-maize" />
        Teams
      </h2>
      <SectionIntro about="teams" summary="Split everyone who's here into even teams.">
        Split everyone who&apos;s here into random, even teams (sizes differ by at most 1, unless a team has a size limit).
        Everyone checked in counts as here, unless they left or missed the roll call (it asks everyone to tap “I&apos;m here”). Each
        team can have its own private server link: members see only their own team, its link and their teammates, on Play
        and Check In. While the event is live, members can also pick or switch teams on the event page, until you
        draw teams: that locks them.
      </SectionIntro>

      <div ref={panel} tabIndex={-1} className={`${card} space-y-5 p-5 outline-none sm:p-6`}>
        <RollCallControl onChanged={reload} />
        {teams.length === 0 ? (
          <SetUp pending={pending} onSetUp={(n) => run(() => setTeamCount(eventId, n))} />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {assigned === 0 ? (
                <button type="button" disabled={pending || running || settings.locked} onClick={() => run(() => shuffleTeams(eventId), "Teams assigned and locked.", CHECK_FIRST)} className={button()}>
                  <Shuffle aria-hidden="true" />
                  Randomly assign
                </button>
              ) : (
                <button
                  type="button"
                  disabled={pending || running || newcomers.length === 0}
                  onClick={() =>
                    run(
                      () => assignNewcomers(eventId),
                      (r) => {
                        const n = (r as { placed?: number }).placed ?? 0;
                        return n ? `Placed ${n} ${n === 1 ? "newcomer" : "newcomers"}.` : "Nobody new to place.";
                      },
                    )
                  }
                  className={button({ variant: "secondary" })}
                >
                  <UserPlus aria-hidden="true" />
                  Assign newcomers{newcomers.length ? ` (${newcomers.length})` : ""}
                </button>
              )}
              <ShowOnProjector view="teams" name="teams" />
              {running && <p className="w-full text-sm text-fg-2">Teams can be drawn once the roll call ends.</p>}
            </div>

            {dontFit > 0 && (
              <p data-testid="teams-dont-fit" className="flex items-start gap-2 rounded-xl border border-maize/50 bg-maize/10 px-4 py-3 text-sm text-fg">
                <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-maize" />
                <span>
                  <strong className="font-semibold">{dontFitText(dontFit)}.</strong> Every team is at its limit. Raise a limit or
                  clear it, then Assign newcomers; or move someone in by hand.
                </span>
              </p>
            )}

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-x-3">
                <p className="min-w-0 text-sm text-fg-2">Open a team, then tap a person to move them or mark them left.</p>
                <button type="button" onClick={() => setOpenTeams(allOpen ? new Set() : new Set(teams.map((t) => t.id)))} className={button({ variant: "ghost", size: "sm", className: "shrink-0" })}>
                  {allOpen ? "Close all" : "Open all"}
                  <span className="sr-only"> teams</span>
                </button>
              </div>
              <ul className="grid items-start gap-3 lg:grid-cols-2" aria-label="Teams">
                {teams.map((t) => (
                  <TeamCard
                    key={t.id}
                    team={t}
                    open={openTeams.has(t.id)}
                    onToggle={() =>
                      setOpenTeams((was) => {
                        const next = new Set(was);
                        if (!next.delete(t.id)) next.add(t.id);
                        return next;
                      })
                    }
                    pending={pending}
                    run={run}
                    onPick={setPicked}
                  />
                ))}
              </ul>
            </div>

            {[
              { title: "Not on a team", people: present },
              { title: "Didn't answer the roll call", people: noAnswer },
              { title: "Left", people: left },
            ].map(
              ({ title, people }) =>
                people.length > 0 && (
                  <div key={title} className="rounded-xl border border-dashed border-line p-4">
                    <h3 className="text-base font-semibold text-fg">
                      {title} <span className="text-fg-3 tabular-nums">({people.length})</span>
                    </h3>
                    <ul className="mt-2 divide-y divide-line/40" aria-label={title}>
                      {people.map((p) => (
                        <PersonRow key={p.user_id} person={p} onPick={setPicked} />
                      ))}
                    </ul>
                  </div>
                ),
            )}

            {isOwner && <AddToTeam eventId={eventId} eventTitle={eventTitle} teams={teams} onDone={reload} />}

            <PersonDialog
              person={pickedPerson}
              team={pickedTeam}
              teams={teams}
              pending={pending}
              onClose={closePerson}
              onMove={(to) => {
                if (picked) moveTo(picked, to);
                closePerson();
              }}
              onPresence={reload}
            />

            {/* Below the teams: set once, then rarely needed. */}
            <div className="border-t border-line/50 pt-2">
              <h3>
                <button type="button" aria-expanded={showOptions} aria-controls={`${eventId}-team-options`} onClick={() => setOptions(!showOptions)} className="flex min-h-11 w-full items-center gap-2 text-left font-semibold text-fg hover:text-maize">
                  <span className="flex-1">Team options</span>
                  {settings.locked && (
                    <span className="inline-flex items-center gap-1.5 text-sm font-normal text-fg-2">
                      <Lock aria-hidden="true" className="size-4 text-maize" />
                      Locked
                    </span>
                  )}
                  <ChevronDown aria-hidden="true" className={`size-5 text-fg-3 transition-transform ${showOptions ? "rotate-180" : ""}`} />
                </button>
              </h3>
              <div id={`${eventId}-team-options`} hidden={!showOptions} className="space-y-4 pt-2">
                {settings.locked && (
                  <p className="text-sm text-fg-2">
                    <strong className="font-semibold text-fg">Teams are locked.</strong> Members can&apos;t pick, switch or leave. Unlock to reshuffle or
                    change the number of teams. You can still move people.
                  </p>
                )}
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <label htmlFor={`${eventId}-team-count`} className={labelStyle}>
                      Number of teams
                    </label>
                    <select
                      id={`${eventId}-team-count`}
                      value={teams.length}
                      disabled={pending || settings.locked}
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        const dropped = teams.slice(n);
                        const people = dropped.reduce((sum, t) => sum + t.members.length, 0);
                        if (people && !window.confirm(`Remove ${dropped.map((t) => teamLabel(t.name)).join(", ")}? ${people} ${people === 1 ? "person" : "people"} on ${dropped.length === 1 ? "it" : "them"} won't be on a team.`)) return;
                        run(() => setTeamCount(eventId, n));
                      }}
                      className={`${field} w-28`}
                    >
                      {COUNTS.map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </div>
                  {assigned > 0 && (
                    <button
                      type="button"
                      disabled={pending || running || settings.locked}
                      onClick={() => {
                        if (window.confirm("Reshuffle everyone here into new random teams? Everyone's team can change.")) run(() => shuffleTeams(eventId), "Teams reshuffled and locked.", CHECK_FIRST);
                      }}
                      className={button({ variant: "secondary" })}
                    >
                      <Shuffle aria-hidden="true" />
                      Reshuffle
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => run(() => updateTeamSettings(eventId, { locked: !settings.locked }), settings.locked ? "Teams unlocked." : "Teams locked.")}
                    className={button({ variant: "secondary" })}
                  >
                    {settings.locked ? <LockOpen aria-hidden="true" /> : <Lock aria-hidden="true" />}
                    {settings.locked ? "Unlock teams" : "Lock teams"}
                  </button>
                  <Link href={`/officer/events/${eventId}/teams`} className={button({ variant: "secondary" })}>
                    <MonitorPlay aria-hidden="true" />
                    Present teams
                  </Link>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-6">
                  <Toggle
                    checked={settings.include_officers}
                    disabled={pending}
                    onChange={(v) => run(() => updateTeamSettings(eventId, { include_officers: v }))}
                    label="Include officers"
                    hint="spread one per team first, in random assignment and newcomers"
                  />
                  <Toggle
                    checked={settings.auto_assign}
                    disabled={pending}
                    onChange={(v) => run(() => updateTeamSettings(eventId, { auto_assign: v }))}
                    label="Auto-assign new check-ins"
                    hint="to the smallest team with room"
                  />
                </div>
                <button
                  type="button"
                  disabled={pending || settings.locked}
                  onClick={() => {
                    if (window.confirm("Remove all teams? Everyone's team and every team link go away.")) run(() => deleteTeams(eventId), "Teams removed.");
                  }}
                  className={button({ variant: "ghost", size: "sm" })}
                >
                  <Trash2 aria-hidden="true" />
                  Remove teams
                </button>
              </div>
            </div>
            <Toast message={message} pending={pending} onClose={() => setMessage(null)} />
          </>
        )}
      </div>
    </section>
  );
}

function SetUp({ pending, onSetUp }: { pending: boolean; onSetUp: (n: number) => void }) {
  const [n, setN] = useState(4);
  const id = useId();
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSetUp(n);
      }}
    >
      <div>
        <label htmlFor={id} className={labelStyle}>
          Number of teams
        </label>
        <select id={id} value={n} onChange={(e) => setN(Number(e.target.value))} className={`${field} w-28`}>
          {COUNTS.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>
      <button type="submit" disabled={pending} className={button()}>
        <Swords aria-hidden="true" />
        Set up teams
      </button>
    </form>
  );
}

/** What just happened, in view wherever you've scrolled to: above the phone tab bar, or in the corner. */
function Toast({ message, pending, onClose }: { message: Message; pending: boolean; onClose: () => void }) {
  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-tab-bar z-30 flex justify-center lg:right-6 lg:bottom-6 lg:left-auto">
      {/* Always here, so screen readers hear what's put in it. */}
      <div aria-live="polite">
        {message && (
          <div className={`flex max-w-md items-center gap-1 rounded-xl border bg-elevated py-1 pr-1 pl-4 shadow-lift ${message.tone === "bad" ? "border-bad/60" : "border-ok/60"}`}>
            <p role={message.tone === "bad" ? "alert" : "status"} className={`min-w-0 flex-1 py-2 text-sm font-semibold ${message.tone === "bad" ? "text-bad" : "text-fg"}`}>
              {message.text}
            </p>
            {message.undo && (
              <button type="button" disabled={pending} onClick={message.undo} className={button({ variant: "ghost", size: "sm", className: "pointer-events-auto text-maize!" })}>
                Undo
              </button>
            )}
            <button type="button" aria-label="Dismiss" onClick={onClose} className={button({ variant: "ghost", size: "sm", className: "pointer-events-auto px-2.5" })}>
              <X aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function Toggle({ checked, disabled, onChange, label, hint }: { checked: boolean; disabled: boolean; onChange: (v: boolean) => void; label: string; hint: string }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-fg">
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className={switchInput}
      />
      <span>
        <span className="font-semibold">{label}</span> <span className="text-fg-3">{hint}</span>
      </span>
    </label>
  );
}

function Swatch({ color }: { color: string }) {
  return <span aria-hidden="true" className="inline-block size-4 shrink-0 rounded-full ring-2 ring-white/20" style={{ backgroundColor: color }} />;
}

/** One team: a line with its name and size; open, its link, limit and people too. */
function TeamCard({
  team,
  open,
  onToggle,
  pending,
  run,
  onPick,
}: {
  team: Team;
  open: boolean;
  onToggle: () => void;
  pending: boolean;
  run: (action: () => Result, ok?: string) => void;
  onPick: (userId: string) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [editingLink, setEditingLink] = useState(false);
  const [editingMax, setEditingMax] = useState(false);
  const full = isTeamFull(team);
  const over = team.max_size != null && team.members.length > team.max_size;
  const name = teamLabel(team.name);
  const id = useId();
  const renameButton = useFocusBack(renaming);
  const linkButton = useFocusBack(editingLink);
  const maxButton = useFocusBack(editingMax);
  const size = (
    <span
      data-testid="team-size"
      role="img"
      className={`shrink-0 rounded-md px-2 py-0.5 text-sm font-bold tabular-nums ${over ? "bg-bad/10 text-bad" : full ? "bg-maize/15 text-maize" : "bg-elevated text-fg"}`}
      aria-label={
        team.max_size == null
          ? `${team.members.length} ${team.members.length === 1 ? "member" : "members"}`
          : `${team.members.length} of ${team.max_size} places${over ? ", over the limit" : full ? ", full" : ""}`
      }
    >
      {teamSizeText(team)}
    </span>
  );

  return (
    <li aria-label={name} className="overflow-hidden rounded-xl border border-line/70 bg-bg-2/50" style={{ borderTopColor: team.color, borderTopWidth: 4 }}>
      <div className="flex items-center gap-1 pr-2">
        <h3 className="min-w-0 flex-1">
          <button type="button" aria-expanded={open} aria-controls={`${id}-body`} onClick={onToggle} className="flex min-h-14 w-full items-center gap-2.5 pr-2 pl-4 text-left text-lg font-bold text-fg hover:text-maize">
            <Swatch color={team.color} />
            <span className="min-w-0 flex-1 truncate">{name}</span>
            {!team.url && !open && <span className="shrink-0 text-xs font-normal text-fg-3">No link</span>}
            {size}
            <ChevronDown aria-hidden="true" className={`size-5 shrink-0 text-fg-3 transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
        </h3>
        {open && !renaming && (
          <button ref={renameButton} type="button" aria-label={`Rename ${name}`} title={`Rename ${name}`} onClick={() => setRenaming(true)} className={button({ variant: "ghost", size: "sm", className: "px-2.5" })}>
            <Pencil />
          </button>
        )}
      </div>
      <div id={`${id}-body`} hidden={!open} className="space-y-3 px-4 pb-4">
        {renaming && (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const value = String(new FormData(e.currentTarget).get("name") ?? "");
              run(() => renameTeam(team.id, value));
              setRenaming(false);
            }}
          >
            <div className="min-w-0 flex-1">
              <label htmlFor={`${id}-name`} className={labelStyle}>
                Name for {name}
              </label>
              <input id={`${id}-name`} name="name" defaultValue={team.name} maxLength={TEAM_NAME_MAX} required autoFocus autoComplete="off" className={field} />
            </div>
            <button type="submit" disabled={pending} className={button({ size: "sm" })}>
              <Check aria-hidden="true" />
              Save name
            </button>
            <button type="button" onClick={() => setRenaming(false)} className={button({ variant: "ghost", size: "sm" })}>
              <X aria-hidden="true" />
              Cancel
            </button>
          </form>
        )}

        {editingLink ? (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              const value = String(new FormData(e.currentTarget).get("url") ?? "");
              run(() => setTeamServer(team.id, value, String(new FormData(e.currentTarget).get("host") ?? "")), value.trim() ? `${name}'s link saved.` : `${name}'s link cleared.`);
              setEditingLink(false);
            }}
          >
            <label htmlFor={`${id}-url`} className={labelStyle}>
              Private server link for {name}
            </label>
            <input
              id={`${id}-url`}
              name="url"
              defaultValue={team.url ?? ""}
              maxLength={GAME_LINK_MAX + 20}
              inputMode="url"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              placeholder="roblox.com/…"
              className={field}
            />
            <p className="text-xs text-fg-3">roblox.com links only. Only {name}&apos;s members see it, while the event is on. Leave empty to clear.</p>
            <div>
              <label htmlFor={`${id}-host`} className={labelStyle}>
                Server host <span className="font-normal text-fg-3">(optional)</span>
              </label>
              <input id={`${id}-host`} name="host" defaultValue={team.host ?? ""} maxLength={SERVER_HOST_MAX} autoComplete="off" placeholder="Roblox display name" className={field} />
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={pending} className={button({ size: "sm" })}>
                <Check aria-hidden="true" />
                Save link
              </button>
              <button type="button" onClick={() => setEditingLink(false)} className={button({ variant: "ghost", size: "sm" })}>
                <X aria-hidden="true" />
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <div className="flex items-center gap-2">
            <Link2 aria-hidden="true" className="size-4 shrink-0 text-fg-3" />
            {team.url ? (
              <span className="min-w-0 flex-1 text-sm text-fg-2">
                <a href={team.url} target="_blank" rel="noopener noreferrer" className="block truncate underline decoration-line underline-offset-2 hover:text-maize">
                  {team.url}
                </a>
                {team.host && <span className="block truncate">Host: {team.host}</span>}
              </span>
            ) : (
              <span className="min-w-0 flex-1 text-sm text-fg-3">No server link yet</span>
            )}
            <button ref={linkButton} type="button" onClick={() => setEditingLink(true)} className={button({ variant: "secondary", size: "sm" })}>
              {team.url ? "Edit link" : "Add link"}
              <span className="sr-only"> for {name}</span>
            </button>
          </div>
        )}

        {editingMax ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const value = String(new FormData(e.currentTarget).get("max") ?? "");
              run(() => setTeamMax(team.id, value), value.trim() ? `${name} is limited to ${value.trim()}.` : `${name} has no limit.`);
              setEditingMax(false);
            }}
          >
            <div>
              <label htmlFor={`${id}-max`} className={labelStyle}>
                Max size for {name}
              </label>
              <input
                id={`${id}-max`}
                name="max"
                type="number"
                inputMode="numeric"
                min={1}
                max={TEAM_MAX_SIZE}
                step={1}
                defaultValue={team.max_size ?? ""}
                placeholder="No limit"
                autoFocus
                aria-describedby={`${id}-max-hint`}
                className={`${field} w-32`}
              />
            </div>
            <button type="submit" disabled={pending} className={button({ size: "sm" })}>
              <Check aria-hidden="true" />
              Save limit
            </button>
            <button type="button" onClick={() => setEditingMax(false)} className={button({ variant: "ghost", size: "sm" })}>
              <X aria-hidden="true" />
              Cancel
            </button>
            <p id={`${id}-max-hint`} className="w-full text-xs text-fg-3">
              1 to {TEAM_MAX_SIZE}, officers included. Leave empty for no limit. Lowering it takes nobody off.
            </p>
          </form>
        ) : (
          <div className="flex items-center gap-2">
            <UsersRound aria-hidden="true" className="size-4 shrink-0 text-fg-3" />
            <span className="min-w-0 flex-1 text-sm text-fg-2">
              {team.max_size == null ? <span className="text-fg-3">No size limit</span> : <>Limit {team.max_size}{over ? " (over)" : full ? " (full)" : ""}</>}
            </span>
            <button ref={maxButton} type="button" onClick={() => setEditingMax(true)} className={button({ variant: "secondary", size: "sm" })}>
              {team.max_size == null ? "Set limit" : "Edit limit"}
              <span className="sr-only"> for {name}</span>
            </button>
          </div>
        )}

        {team.members.length === 0 ? (
          <p className="text-sm text-fg-3">Nobody on this team yet.</p>
        ) : (
          <ul className="divide-y divide-line/40" aria-label={`${name} members`}>
            {team.members.map((p) => (
              <PersonRow key={p.user_id} person={p} onTeam onPick={onPick} />
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

/** A person, as one button: tapping them opens their dialog. */
function PersonRow({ person, onTeam = false, onPick }: { person: TeamPerson; onTeam?: boolean; onPick: (userId: string) => void }) {
  const { states } = usePresence();
  const silent = onTeam && states[person.user_id] === "no_answer";
  return (
    <li>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => onPick(person.user_id)}
        className="flex min-h-11 w-full items-center gap-2 rounded-lg py-1.5 text-left text-sm font-semibold text-fg hover:text-maize"
      >
        <span className="min-w-0 flex-1">
          {officerName(person)}
          {person.is_officer && <span className="ml-2 rounded-md bg-elevated px-1.5 py-0.5 align-middle text-xs font-semibold text-fg-2">Officer</span>}
          {silent && <span className="ml-2 rounded-md bg-maize/15 px-1.5 py-0.5 align-middle text-xs font-semibold text-maize">No answer</span>}
        </span>
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-fg-3" />
      </button>
    </li>
  );
}

/** Someone's dialog: Here / Left, and a button for each other team, or off their team (unless they left). */
function PersonDialog({
  person,
  team,
  teams,
  pending,
  onClose,
  onMove,
  onPresence,
}: {
  person: TeamPerson | null;
  team: Team | null;
  teams: Team[];
  pending: boolean;
  onClose: () => void;
  onMove: (teamId: string | null) => void;
  onPresence: () => Promise<void>;
}) {
  const { states } = usePresence();
  const name = person ? officerName(person) : "";
  const gone = !!person && states[person.user_id] === "left";
  return (
    <ConfirmDialog
      open={!!person}
      title={name}
      onCancel={onClose}
      actions={
        <button type="button" onClick={onClose} className={button({ variant: "ghost", full: true })}>
          Close
        </button>
      }
    >
      {person && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>{gone ? "Left the event" : team ? `On ${teamLabel(team.name)}` : "Not on a team"}</p>
            <PresenceButtons userId={person.user_id} name={name} onChanged={onPresence} />
          </div>
          {!gone && (
            <div role="group" aria-label={`Move ${name}`} className="space-y-2 border-t border-line/60 pt-3">
              <p className="font-semibold text-fg">{team ? "Move to" : "Put on"}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {teams
                  .filter((t) => t.id !== team?.id)
                  .map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      disabled={pending}
                      onClick={() => onMove(t.id)}
                      className="flex min-h-11 items-center gap-2 rounded-[10px] border border-fg-3/70 bg-bg-2 px-3 text-left font-semibold text-fg hover:border-maize disabled:opacity-60"
                    >
                      <Swatch color={t.color} />
                      <span className="min-w-0 flex-1 truncate">{teamLabel(t.name)}</span>
                      <span className="shrink-0 text-xs font-normal text-fg-2 tabular-nums">
                        {teamSizeText(t)}
                        {isTeamFull(t) && " full"}
                      </span>
                    </button>
                  ))}
              </div>
              {team && (
                <button type="button" disabled={pending} onClick={() => onMove(null)} className={button({ variant: "secondary", size: "sm", full: true })}>
                  <X aria-hidden="true" />
                  Remove from team
                </button>
              )}
            </div>
          )}
        </>
      )}
    </ConfirmDialog>
  );
}

/**
 * Owner only (rendered only for the owner; the database refuses everyone
 * else): find someone who isn't checked in, mark them attended (a manual
 * entry) and put them on a team, in one step.
 */
function AddToTeam({ eventId, eventTitle, teams, onDone }: { eventId: string; eventTitle: string; teams: Team[]; onDone: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<MemberMatch[]>([]);
  const [searched, setSearched] = useState("");
  const [picked, setPicked] = useState<MemberMatch | null>(null);
  const [teamId, setTeamId] = useState(teams[0]?.id ?? "");
  const [message, setMessage] = useState<Message>(null);
  const [searching, startSearch] = useTransition();
  const [saving, startSave] = useTransition();
  const id = useId();
  const openButton = useFocusBack(open);

  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (q.length < 2) return;
    const timer = setTimeout(() => {
      startSearch(async () => {
        const res = await attempt(() => searchMembersForAttendance(eventId, q));
        setMatches(res.matches ?? []);
        if (!res.error) setSearched(q);
        if (res.error) setMessage({ tone: "bad", text: res.error });
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [eventId, open, query]);

  const close = () => {
    setOpen(false);
    setQuery("");
    setMatches([]);
    setSearched("");
    setPicked(null);
  };
  const team = teams.find((t) => t.id === teamId) ?? teams[0];
  const showResults = query.trim().length >= 2 && searched === query.trim();

  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <button
          ref={openButton}
          type="button"
          className={button({ variant: "secondary", size: "sm" })}
          onClick={() => {
            setMessage(null);
            setOpen(true);
          }}
        >
          <UserPlus aria-hidden="true" />
          Add to team
        </button>
        {message && (
          <p role={message.tone === "bad" ? "alert" : "status"} className={`text-sm font-semibold ${message.tone === "bad" ? "text-bad" : "text-ok"}`}>
            {message.text}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4 rounded-xl border border-line bg-bg-2/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-fg">Add to team</h3>
        <p className="text-sm text-fg-3">Owner only. Marks them attended (“Added manually”) and puts them on the team.</p>
      </div>
      {picked && team ? (
        <div className="space-y-3">
          <div>
            <label htmlFor={`${id}-team`} className={labelStyle}>
              Team
            </label>
            <select id={`${id}-team`} autoFocus value={team.id} onChange={(e) => setTeamId(e.target.value)} className={`${field} max-w-xs`}>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {teamLabel(t.name)}
                  {t.max_size != null ? ` (${teamSizeText(t)}${isTeamFull(t) ? ", full" : ""})` : ""}
                </option>
              ))}
            </select>
          </div>
          <p className="text-fg">
            Mark {picked.short} as attended {eventTitle} and add them to {teamLabel(team.name)}?
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              className={button({ size: "sm" })}
              disabled={saving}
              onClick={() =>
                startSave(async () => {
                  // A full team: ask first (and again if it filled up meanwhile).
                  let override = false;
                  if (isTeamFull(team)) {
                    if (!window.confirm(fullTeamQuestion(team))) return;
                    override = true;
                  }
                  let res = await attempt(() => ownerAddToTeam(eventId, picked.id, team.id, override));
                  if (res.full && window.confirm(`${res.error ?? `${team.name} is full`}. Move anyway?`)) {
                    res = await attempt(() => ownerAddToTeam(eventId, picked.id, team.id, true));
                  }
                  if (res.error) return setMessage({ tone: "bad", text: res.error });
                  setMessage({ tone: "ok", text: `Added ${picked.short} to ${teamLabel(team.name)}.` });
                  close();
                  await onDone();
                })
              }
            >
              {saving ? "Saving…" : "Add to team"}
            </button>
            <button type="button" className={button({ variant: "secondary", size: "sm" })} disabled={saving} onClick={() => setPicked(null)}>
              Back
            </button>
          </div>
          {message?.tone === "bad" && (
            <p role="alert" className="text-sm font-semibold text-bad">
              {message.text}
            </p>
          )}
        </div>
      ) : (
        <>
          <div>
            <label htmlFor={`${id}-search`} className={labelStyle}>
              Search members
            </label>
            <div className="relative">
              <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-fg-3" />
              <input
                id={`${id}-search`}
                type="search"
                autoFocus
                autoComplete="off"
                value={query}
                maxLength={50}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Name or uniqname"
                className={`${field} pl-10`}
              />
            </div>
          </div>
          <div aria-live="polite">
            {searching && !showResults && <p className="text-sm text-fg-3">Searching…</p>}
            {showResults && matches.length === 0 && <p className="text-sm text-fg-3">No members match “{searched}”.</p>}
            {showResults && matches.length > 0 && (
              <ul className="divide-y divide-line/40 rounded-xl border border-line/50">
                {matches.map((m) => (
                  <li key={m.id} className="flex min-h-14 items-center justify-between gap-3 px-3 py-2">
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-fg">{m.name}</span>
                      <span className="block truncate text-sm text-fg-2">{m.uniqname}</span>
                    </span>
                    {m.attended ? (
                      <span className="shrink-0 text-sm text-fg-3">Checked in: use Move</span>
                    ) : (
                      <button type="button" className={button({ variant: "secondary", size: "sm" })} aria-label={`Pick ${m.name} (${m.uniqname})`} onClick={() => setPicked(m)}>
                        Pick
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <button type="button" className={button({ variant: "secondary", size: "sm" })} onClick={close}>
            Cancel
          </button>
        </>
      )}
    </div>
  );
}
