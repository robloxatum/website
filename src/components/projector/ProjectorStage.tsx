"use client";

import { CalendarX2, Hand, Lock, PartyPopper } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PollResults } from "@/components/polls/PollResults";
import { CheckinBoard } from "@/components/present/CheckinBoard";
import { FitBox } from "@/components/present/FitBox";
import { CheckinStrip, ITEM_COLUMN, itemTitle, Kicker, Options } from "@/components/present/LiveParts";
import { TeamGrid } from "@/components/present/TeamGrid";
import { PackedWordCloud } from "@/components/questions/PackedWordCloud";
import { kindLabel } from "@/lib/live-polls";
import { ANSWER_MAX } from "@/lib/live-questions";
import { clock } from "@/lib/presence";
import { projectorPollRows, type ProjectorPayload } from "@/lib/projector";
import { TimerBig } from "./ProjectorTimer";
import { RaffleStage } from "./RaffleStage";

type Of<V extends ProjectorPayload["view"]> = Extract<ProjectorPayload, { view: V }>;

/**
 * What the room sees, and nothing else: no buttons, no officer wording. The
 * officers' projector window and paired screens both draw exactly this, from
 * the same reply. Exactly one screen, no scrolling.
 */
export function ProjectorStage({ payload: p, checkinUrl }: { payload: ProjectorPayload; checkinUrl: string }) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col" data-testid="projector-view" data-view={p.view}>
      {p.timer?.big ? (
        <TimerBig timer={p.timer} title={p.title} />
      ) : p.view === "poll" ? (
        <WithCheckin p={p} checkinUrl={checkinUrl} over={p.data.status === "closed"}>
          <PollView p={p} />
        </WithCheckin>
      ) : p.view === "question" ? (
        <WithCheckin p={p} checkinUrl={checkinUrl} over={!p.data.is_open}>
          <QuestionView p={p} />
        </WithCheckin>
      ) : p.view === "raffle" ? (
        <RaffleStage key={p.data.id} raffle={p.data} eventTitle={p.title} />
      ) : p.view === "teams" ? (
        <TeamsView p={p} />
      ) : p.view === "roll_call" ? (
        <RollCallView p={p} checkinUrl={checkinUrl} />
      ) : (
        <Idle p={p} checkinUrl={checkinUrl} />
      )}
    </div>
  );
}

function Message({ Icon, title, text }: { Icon: typeof Lock; title: string; text: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 text-center sm:gap-8">
      <Icon aria-hidden="true" className="size-16 text-maize sm:size-28" />
      <h1 className="text-3xl leading-tight text-balance text-fg sm:text-7xl">{title}</h1>
      <p className="text-lg text-fg-2 sm:text-3xl">{text}</p>
    </div>
  );
}

/** When nothing else is chosen: the title, the QR and the code. Afterwards, thanks. */
function Idle({ p, checkinUrl }: { p: ProjectorPayload; checkinUrl: string }) {
  const bump = useBump(p.count);
  if (p.state !== "active") return <Message Icon={CalendarX2} title={p.state === "cancelled" ? "This event is cancelled" : "This event is over"} text={p.title} />;
  if (p.over && !p.checkin_open) return <Message Icon={PartyPopper} title="Thanks for coming!" text={p.title} />;
  if (!p.code) return <Message Icon={Lock} title={p.title} text={p.started ? "Check-in is closed." : "Check-in opens soon."} />;
  return (
    <>
      <h1 className="mt-2 shrink-0 text-center text-2xl leading-tight text-fg sm:mt-4 sm:text-5xl">{p.title}</h1>
      <CheckinBoard code={p.code} checkinUrl={checkinUrl} isOpen status="Check-in is open" count={p.count} bump={bump} capacity={p.capacity} game={null} />
    </>
  );
}

/** Goes up each time the count does, for a pop. */
function useBump(count: number | null) {
  const [seen, setSeen] = useState({ count, bump: 0 });
  if (seen.count !== count) setSeen({ count, bump: seen.bump + (count !== null && seen.count !== null && count > seen.count ? 1 : 0) });
  return seen.bump;
}

/** A poll or question beside the check-in QR, so late arrivals can still join in. */
function WithCheckin({ p, checkinUrl, over, children }: { p: ProjectorPayload; checkinUrl: string; over: boolean; children: React.ReactNode }) {
  const bump = useBump(p.count);
  return (
    <div className="mt-3 flex min-h-0 flex-1 flex-col gap-3 sm:mt-6 sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,2.4fr)] sm:grid-rows-[minmax(0,1fr)] sm:gap-10">
      <FitBox className="shrink-0 max-sm:max-h-[26%] sm:h-full">
        <CheckinStrip code={p.code} checkinUrl={checkinUrl} closedText="Check-in closed" count={p.count} bump={bump} over={over} />
      </FitBox>
      {children}
    </div>
  );
}

function PollView({ p }: { p: Of<"poll"> }) {
  const poll = p.data;
  return (
    <FitBox className={ITEM_COLUMN}>
      <div>
        <Kicker eventTitle={p.title} kind={kindLabel(poll.kind)} status={poll.status === "open" ? "Open" : poll.status === "closed" ? "Closed" : "Not open yet"} />
        <h1 className={itemTitle(!!poll.results)}>{poll.question}</h1>
        <div className="mt-3 sm:mt-8">
          {poll.results ? (
            <PollResults kind={poll.kind} rows={projectorPollRows(poll.results)} status={poll.status} live={poll.live_results} revealed={poll.revealed} big />
          ) : (
            <Options kind={poll.kind} options={poll.options} />
          )}
        </div>
      </div>
    </FitBox>
  );
}

function QuestionView({ p }: { p: Of<"question"> }) {
  const q = p.data;
  const heading = (
    <>
      <Kicker eventTitle={p.title} kind="Live question" status={q.is_open ? "Open" : "Closed"} />
      <h1 className={itemTitle(!!q.answers)}>{q.text}</h1>
    </>
  );
  if (!q.answers) {
    return (
      <FitBox className={ITEM_COLUMN}>
        <div>
          {heading}
          <p className="mt-3 rounded-3xl border border-line bg-surface px-5 py-4 text-center font-display text-xl font-extrabold text-fg sm:mt-8 sm:px-8 sm:py-8 sm:text-4xl">
            {q.is_open ? <>Type your answer on your phone (up to {ANSWER_MAX} characters)</> : "Answers are closed. Thanks!"}
          </p>
        </div>
      </FitBox>
    );
  }
  return (
    <div className={`flex min-h-0 flex-col ${ITEM_COLUMN}`}>
      <FitBox className="max-h-[45%] shrink-0">{heading}</FitBox>
      <div className="mt-3 min-h-0 flex-1 sm:mt-6">
        {q.word_cloud ? (
          <PackedWordCloud texts={q.answers.map((a) => a.text)} seed={q.id} empty="Words from the answers will show up here." />
        ) : q.answers.length === 0 ? (
          <p className="mt-6 text-center text-lg text-fg-2 sm:text-3xl">Answers will show up here.</p>
        ) : (
          <FitBox className="h-full">
            <ul className="grid gap-2 sm:grid-cols-2 sm:gap-4" aria-label="Answers">
              {q.answers.map((a) => (
                <li
                  key={a.id}
                  className="rounded-2xl border border-line bg-surface px-3 py-2 text-center font-display text-lg leading-snug font-extrabold break-words text-fg motion-safe:animate-pop sm:rounded-3xl sm:px-5 sm:py-4 sm:text-3xl"
                >
                  {a.text}
                </li>
              ))}
            </ul>
          </FitBox>
        )}
      </div>
    </div>
  );
}

function TeamsView({ p }: { p: Of<"teams"> }) {
  const total = p.data.reduce((n, t) => n + t.members.length, 0);
  return (
    <>
      <div className="mt-1 flex shrink-0 items-end justify-between gap-3 sm:mt-4">
        <div className="min-w-0">
          <p className="truncate text-sm text-fg-2 sm:text-xl">{p.title}</p>
          <h1 className="text-2xl leading-tight text-maize sm:text-5xl">Teams</h1>
        </div>
        <p className="shrink-0 text-sm font-semibold text-fg-2 tabular-nums sm:text-xl">
          {total} {total === 1 ? "player" : "players"} · {p.data.length} teams
        </p>
      </div>
      <div className="relative mt-3 min-h-0 flex-1 sm:mt-5">
        <TeamGrid teams={p.data.map((t) => ({ id: String(t.position), name: t.name, color: t.color, max_size: t.max_size, names: t.members }))} />
      </div>
    </>
  );
}

function RollCallView({ p, checkinUrl }: { p: Of<"roll_call">; checkinUrl: string }) {
  const { running, ends_in, answered } = p.data;
  const site = checkinUrl.replace(/^https?:\/\//, "").replace(/\/checkin.*$/, "");
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 text-center sm:gap-8">
      <Hand aria-hidden="true" className="size-14 text-maize sm:size-24" />
      <h1 className="text-3xl leading-tight text-balance text-maize sm:text-7xl">{running ? "Still here? Tap “I’m here” on your phone" : "Roll call done. Thanks!"}</h1>
      {running && (
        <p className="text-lg text-fg-2 sm:text-3xl">
          Don&apos;t see it? Open <span className="font-bold break-words text-fg">{site}/play</span>
        </p>
      )}
      <p className="text-lg text-fg-2 sm:text-3xl">
        <span className="font-display text-5xl font-extrabold text-fg tabular-nums sm:text-8xl">{answered}</span> answered
      </p>
      {running && <TimeLeft key={ends_in} seconds={ends_in} />}
    </div>
  );
}

/** Counts down from what the database said was left (never this computer's clock). */
function TimeLeft({ seconds }: { seconds: number }) {
  const [left, setLeft] = useState(seconds);
  const until = useRef(0);
  useEffect(() => {
    until.current = performance.now() + seconds * 1000;
    const t = setInterval(() => setLeft(Math.max(0, (until.current - performance.now()) / 1000)), 500);
    return () => clearInterval(t);
  }, [seconds]);
  return <p className="text-lg font-semibold text-fg tabular-nums sm:text-3xl">{clock(left)} left</p>;
}
