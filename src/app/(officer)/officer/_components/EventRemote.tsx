"use client";

import { BarChart3, ChevronRight, Hand, MessageCircleQuestion, MonitorCheck, MonitorX, QrCode, Swords, Ticket, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { button, card } from "@/components/ui/styles";
import { POLL_STATUS_LABELS } from "@/lib/live-polls";
import { shortName } from "@/lib/names";
import { ROLL_CALL_DEFAULT } from "@/lib/presence";
import { projectorIsOn, remoteItems, VIEW_NAMES, type ProjectorView } from "@/lib/projector";
import type { PanelData } from "@/lib/panel-reads";
import { usePanel } from "@/lib/read-panel";
import type { TeamsOverview } from "@/lib/teams";
import { useLiveTopics } from "@/lib/use-live-topics";
import { startRollCall } from "../actions";
import type { EventPollRow, EventQuestionRow } from "../data";
import { LiveCheckinToggle } from "./EventConsole";
import { PollActions } from "./LivePollsPanel";
import { RollCallControl, usePresence } from "./Presence";
import { PollOnProjector, ProjectorButton, QuestionOnProjector, useProjector, WheelOnProjector } from "./Projector";
import { RemoteTimer } from "./RemoteTimer";

export type RemoteData = { polls: EventPollRow[]; questions: EventQuestionRow[]; teams: TeamsOverview; wheels: PanelData["wheels"] };

/**
 * One screen to run the event from a phone: what the projector shows now, with
 * its controls, and a big button for everything else it can show. Only on the
 * page while it's open, so it reads its lists again each time.
 */
export function EventRemote({ eventId, initial, openTab }: { eventId: string; initial: RemoteData; openTab: (tab: "polls" | "questions" | "raffle" | "teams") => void }) {
  const { status, pending, error, show, run } = useProjector();
  const { roll_call: rollCall, reload: reloadPresence } = usePresence();
  const [polls, setPolls] = useState(initial.polls);
  const [questions, setQuestions] = useState(initial.questions);
  const [teams, setTeams] = useState(initial.teams);
  const [wheels, setWheels] = useState(initial.wheels);
  const reloadPolls = usePanel("polls", eventId, setPolls);
  const reloadQuestions = usePanel("questions", eventId, setQuestions);
  const reloadTeams = usePanel("teams", eventId, setTeams);
  const reloadWheels = usePanel("wheels", eventId, setWheels);
  useLiveTopics([`poll-results:${eventId}`], () => void reloadPolls(), 15_000, true);
  useLiveTopics([`answers:${eventId}`, `question:${eventId}`], () => void reloadQuestions(), 15_000, true);
  useLiveTopics([`team:${eventId}`], () => void reloadTeams(), 15_000, true);
  // Wheels made on another screen since this page opened.
  useLiveTopics([], () => void reloadWheels(), 15_000, true);
  const [all, setAll] = useState(false);

  const p = status?.projector ?? null;
  const view: ProjectorView = p?.view ?? "idle";
  const itemId = p?.item_id ?? null;
  const on = !!status && projectorIsOn(status);
  const poll = view === "poll" ? polls.find((x) => x.id === itemId) : undefined;
  const question = view === "question" ? questions.find((x) => x.id === itemId) : undefined;
  const wheel = view === "raffle" ? wheels.find((x) => x.id === itemId) : undefined;
  const unknownWheel = view === "raffle" && !wheel;
  useEffect(() => {
    if (unknownWheel) void reloadWheels();
  }, [unknownWheel, reloadWheels]);
  const name = poll?.question ?? question?.text ?? wheel?.name;
  const setUp = teams.teams.length > 0;

  // What was just picked has its controls at the top: bring them into view on a phone.
  const top = useRef<HTMLDivElement>(null);
  const picked = useRef(false);
  const pick: typeof show = (...args) => {
    picked.current = true;
    show(...args);
  };
  useEffect(() => {
    if (!picked.current) return;
    picked.current = false;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    top.current?.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
  }, [view, itemId]);

  const rollCallTile = () => {
    if (rollCall?.running) return pick("roll_call");
    if (!window.confirm(`Start a ${ROLL_CALL_DEFAULT}-minute roll call? Everyone checked in is asked “Still here?” on their phone.`)) return;
    run(async () => {
      const res = await startRollCall(eventId, ROLL_CALL_DEFAULT);
      void reloadPresence();
      return res;
    }, () => pick("roll_call"));
  };

  const items = remoteItems(polls, questions, wheels);
  const shown = all ? items : items.filter((i, n) => n < 5 || i.id === itemId);
  const icons: Record<(typeof items)[number]["view"], LucideIcon> = { poll: BarChart3, question: MessageCircleQuestion, raffle: Ticket };

  let controls: ReactNode = null;
  if (poll) {
    const held = poll.status !== "closed" && !poll.live_results && !poll.revealed_at;
    controls = (
      <>
        <div className="flex flex-wrap items-center gap-2">
          {poll.status !== "draft" && <PollOnProjector inRemote pollId={poll.id} question={poll.question} closed={poll.status === "closed"} held={held} />}
          <PollActions poll={poll} otherOpen={polls.some((x) => x.status === "open" && x.id !== poll.id)} onChanged={reloadPolls} />
        </div>
        <More onClick={() => openTab("polls")}>All polls</More>
      </>
    );
  } else if (question) {
    controls = (
      <>
        <QuestionOnProjector inRemote questionId={question.id} text={question.text} />
        <More onClick={() => openTab("questions")}>Pick answers ({question.answers.length})</More>
      </>
    );
  } else if (wheel) {
    controls = (
      <>
        <WheelOnProjector inRemote wheelId={wheel.id} name={wheel.name} />
        <More onClick={() => openTab("raffle")}>All draws</More>
      </>
    );
  } else if (view === "teams") controls = <More onClick={() => openTab("teams")}>Move people</More>;
  else if (view === "roll_call") controls = <RollCallControl inRemote onChanged={reloadTeams} />;
  else if (view === "idle") controls = <LiveCheckinToggle />;

  return (
    <section aria-labelledby="remote-title" className="space-y-4" data-testid="remote">
      <h2 id="remote-title" className="sr-only">
        Remote
      </h2>
      <div ref={top} className={`${card} scroll-mt-48 space-y-4 p-4 sm:p-5 ${on ? "border-ok/50" : ""}`}>
        <div className="flex items-start justify-between gap-3">
          <div role="status" className="min-w-0">
            <p className={`flex items-center gap-1.5 text-sm font-semibold ${on ? "text-ok" : "text-fg-2"}`}>
              {on ? <MonitorCheck aria-hidden="true" className="size-4 shrink-0" /> : <MonitorX aria-hidden="true" className="size-4 shrink-0" />}
              {on ? "On the projector" : "Projector isn't open"}
            </p>
            <p className="mt-1 font-display text-xl leading-snug font-bold break-words text-fg" data-testid="remote-now">
              {VIEW_NAMES[view]}
              {name && <span className="block text-base font-semibold text-fg-2">{name}</span>}
            </p>
            {p?.timer?.big && <p className="mt-1 text-sm text-fg-2">Behind the timer, which fills the screen.</p>}
            {!on && <p className="mt-1 text-sm text-fg-2">Will show when the projector opens.</p>}
            {p?.set_by_name && view !== "idle" && <p className="mt-1 text-xs text-fg-3">Set by {shortName({ full_name: p.set_by_name, uniqname: "officer" })}</p>}
          </div>
          <ProjectorButton primary={!on} />
        </div>
        {controls}
        {error && (
          <p role="alert" className="text-sm font-semibold text-bad">
            {error}
          </p>
        )}
      </div>

      <RemoteTimer />

      <div role="group" aria-label="Show on the projector" className="space-y-3">
        <div className="grid grid-cols-3 gap-2">
          <Tile Icon={QrCode} label="Check-in QR" on={view === "idle"} disabled={pending} onClick={() => pick("idle")} />
          <Tile Icon={Swords} label="Teams" note={setUp ? undefined : "Not set up"} on={view === "teams"} disabled={pending || !setUp} onClick={() => pick("teams")} />
          <Tile Icon={Hand} label="Roll call" note={rollCall?.running ? "Running" : undefined} on={view === "roll_call"} disabled={pending} onClick={rollCallTile} />
        </div>
        {items.length > 0 ? (
          <ul className="grid gap-2 md:grid-cols-2" aria-label="Polls, questions and raffles">
            {shown.map((i) => {
              const Icon = icons[i.view];
              const isOn = view === i.view && itemId === i.id;
              return (
                <li key={i.id}>
                  <button
                    type="button"
                    aria-pressed={isOn}
                    disabled={pending}
                    onClick={() => !isOn && pick(i.view, i.id, { results: i.view === "poll" && i.status === "closed" })}
                    className={`flex min-h-15 w-full items-center gap-3 rounded-xl border px-4 py-2 text-left transition-colors disabled:opacity-60 ${tone(isOn)}`}
                  >
                    <Icon aria-hidden="true" className={`size-5 shrink-0 ${isOn ? "" : "text-maize"}`} />
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 font-semibold break-words">{i.text}</span>
                      <span className={`block text-xs ${isOn ? "" : "text-fg-3"}`}>
                        {VIEW_NAMES[i.view]} · {i.view === "raffle" ? `${i.entrants} in the draw` : POLL_STATUS_LABELS[i.status]}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-fg-2">Polls, questions and raffle wheels show up here once you make them, in the tabs above.</p>
        )}
        {(all || shown.length < items.length) && (
          <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className={button({ variant: "ghost", size: "sm", full: true })}>
            {all ? "Show fewer" : `Show all ${items.length}`}
          </button>
        )}
      </div>
    </section>
  );
}

const tone = (on: boolean) => (on ? "border-maize bg-maize text-navy" : "border-line bg-white/[0.03] text-fg hover:border-fg-3/70 hover:bg-white/[0.07]");

function Tile({ Icon, label, note, on, disabled, onClick }: { Icon: LucideIcon; label: string; note?: string; on: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={`flex min-h-22 flex-col items-center justify-center gap-1.5 rounded-xl border px-1 py-2 text-center text-sm font-semibold transition-colors disabled:opacity-60 ${tone(on)}`}
    >
      <Icon aria-hidden="true" className={`size-6 ${on ? "" : "text-maize"}`} />
      {label}
      {note && <span className="text-xs font-normal">{note}</span>}
    </button>
  );
}

function More({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={button({ variant: "ghost", size: "sm", className: "-ml-3.5" })}>
      {children}
      <ChevronRight aria-hidden="true" />
    </button>
  );
}
