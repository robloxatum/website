"use client";

import { BarChart3, Cloud, ExternalLink, Flame, List, MonitorCheck, MonitorPlay, MonitorX, QrCode, RotateCw, Unplug, UserX } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { button, field, label as labelStyle } from "@/components/ui/styles";
import { attempt } from "@/lib/attempt";
import { shortName } from "@/lib/names";
import { projectorIsOn, VIEW_NAMES, winnerAfterMs, type ProjectorStatus, type ProjectorView } from "@/lib/projector";
import { usePanel } from "@/lib/read-panel";
import { formatTime } from "@/lib/time";
import { useLiveTopics } from "@/lib/use-live-topics";
import { revealRaffleWinner } from "../actions";
import { hideProjectorCount, pairScreen, projectorWinnerSeen, showOnProjector, spinOnProjector, unpairScreen } from "../projector-actions";

type Options = { results?: boolean; cloud?: boolean; epic?: boolean };
type Projector = {
  eventId: string;
  status: ProjectorStatus | null;
  pending: boolean;
  error: string | null;
  run: (action: () => Promise<{ error?: string }>, done?: () => void) => void;
  show: (view: ProjectorView, itemId?: string | null, options?: Options) => void;
};
const ProjectorContext = createContext<Projector | null>(null);

/** What the event's projector shows, live, for every section of the officer event page. */
export function ProjectorProvider({ eventId, children }: { eventId: string; children: ReactNode }) {
  const [status, setStatus] = useState<ProjectorStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const reload = usePanel("projector-status", eventId, setStatus);
  useLiveTopics([`projector:${eventId}`], () => void reload(), 10_000, true);

  const run: Projector["run"] = (action, done) => {
    setError(null);
    start(async () => {
      const res = await attempt(action);
      if (res.error) setError(res.error);
      else done?.();
      await reload();
    });
  };
  const show: Projector["show"] = (view, itemId = null, options = {}) => run(() => showOnProjector(eventId, view, itemId, options));
  return <ProjectorContext value={{ eventId, status, pending, error, run, show }}>{children}</ProjectorContext>;
}

function useProjector() {
  const p = useContext(ProjectorContext);
  if (!p) throw new Error("Use inside ProjectorProvider");
  return p;
}

/** Is this what the projector shows now? */
function useShowing(view: ProjectorView, itemId: string | null) {
  const p = useProjector().status?.projector;
  return p?.view === view && p.item_id === itemId ? p : null;
}

/** What the projector shows, on every section, with the way back to the QR and to its settings. */
export function ProjectorBar() {
  const { eventId, status, pending, error, show } = useProjector();
  const [open, setOpen] = useState(false);
  if (!status) return null;
  const p = status.projector;
  const view = p?.view ?? "idle";
  const on = projectorIsOn(status);
  return (
    <div className="mt-3 rounded-xl border border-line/70 bg-bg-2 px-3 py-2" data-testid="projector-bar">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="flex min-w-0 flex-1 basis-48 items-start gap-2 text-sm text-fg-2" role="status">
          {on ? <MonitorCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-ok" /> : <MonitorX aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-fg-3" />}
          <span className="min-w-0">
            {on ? (
              <>
                Projector: <strong className="font-semibold text-fg">{VIEW_NAMES[view]}</strong>
              </>
            ) : (
              <>
                Projector isn&apos;t open{view !== "idle" && <> (set to {VIEW_NAMES[view]})</>}
              </>
            )}
            {p?.set_by_name && view !== "idle" && `, set by ${shortName({ full_name: p.set_by_name, uniqname: "officer" })}`}
          </span>
        </p>
        <span className="flex shrink-0 gap-1">
          {view !== "idle" && (
            <button type="button" disabled={pending} onClick={() => show("idle")} className={button({ variant: "secondary", size: "sm" })}>
              <QrCode aria-hidden="true" />
              Back to QR
            </button>
          )}
          <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)} className={button({ variant: on ? "ghost" : "secondary", size: "sm" })}>
            <MonitorPlay aria-hidden="true" />
            Projector
          </button>
        </span>
      </div>
      {error && (
        <p role="alert" className="pb-1 text-sm font-semibold text-bad">
          {error}
        </p>
      )}
      <ProjectorDialog eventId={eventId} open={open} onClose={() => setOpen(false)} />
    </div>
  );
}

/** Open the projector on this computer, or pair another one; unpair; hide the count. */
function ProjectorDialog({ eventId, open, onClose }: { eventId: string; open: boolean; onClose: () => void }) {
  const { status, pending, error, run } = useProjector();
  const [code, setCode] = useState("");
  const screens = status?.screens ?? [];
  return (
    <ConfirmDialog
      open={open}
      title="Projector"
      onCancel={onClose}
      error={error}
      actions={
        <button type="button" onClick={onClose} className={button({ variant: "ghost", full: true })}>
          Close
        </button>
      }
    >
      <p>Open it once, on the computer connected to the projector, and leave it open. Then pick what it shows from any officer&apos;s phone or laptop.</p>
      <a href={`/officer/events/${eventId}/projector`} target="_blank" rel="noopener" className={button({ full: true })}>
        <ExternalLink aria-hidden="true" />
        Open projector on this computer
      </a>
      <form
        className="border-t border-line/60 pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => pairScreen(eventId, code), () => setCode(""));
        }}
      >
        <label htmlFor={`${eventId}-pair`} className={labelStyle}>
          Or pair another computer
        </label>
        <p className="mb-2" id={`${eventId}-pair-hint`}>
          On that computer, open <strong className="break-words text-fg">{typeof window === "undefined" ? "" : window.location.host}/projector</strong> (no sign-in needed) and enter its code here.
        </p>
        <div className="flex gap-2">
          <input
            id={`${eventId}-pair`}
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            maxLength={9}
            required
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-describedby={`${eventId}-pair-hint`}
            placeholder="ABCDEF"
            className={`${field} min-w-0 flex-1 font-bold tracking-[0.2em] uppercase`}
          />
          <button type="submit" disabled={pending} className={button({ variant: "secondary" })}>
            Pair
          </button>
        </div>
      </form>
      {screens.length > 0 && (
        <ul className="divide-y divide-line/40 border-t border-line/60" aria-label="Paired screens">
          {screens.map((s, i) => (
            <li key={s.id} className="flex min-h-12 items-center justify-between gap-3 py-1.5">
              <span className="min-w-0">
                <span className="block font-semibold text-fg">
                  Screen {i + 1} <span className={s.on ? "text-ok" : "text-fg-3"}>{s.on ? "on" : "not answering"}</span>
                </span>
                <span className="block text-xs text-fg-3">
                  Paired {formatTime(s.paired_at)}
                  {s.paired_by_name && ` by ${shortName({ full_name: s.paired_by_name, uniqname: "officer" })}`}
                </span>
              </span>
              <button type="button" disabled={pending} onClick={() => run(() => unpairScreen(eventId, s.id))} className={button({ variant: "secondary", size: "sm" })}>
                <Unplug aria-hidden="true" />
                Unpair<span className="sr-only"> screen {i + 1}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <label className="flex min-h-11 cursor-pointer items-center gap-3 border-t border-line/60 pt-3">
        <input
          type="checkbox"
          role="switch"
          checked={!status?.projector?.hide_count}
          disabled={pending}
          onChange={(e) => {
            const hide = !e.target.checked;
            run(() => hideProjectorCount(eventId, hide));
          }}
          className="size-5 shrink-0 accent-maize"
        />
        <span className="font-semibold text-fg">Show how many are checked in</span>
      </label>
    </ConfirmDialog>
  );
}

/** Switches the projector to this. While it's on: says so, with `children` as its controls. */
export function ShowOnProjector({ view, itemId = null, name, options, disabled, children }: {
  view: ProjectorView;
  itemId?: string | null;
  /** For screen readers, where a page has several. */
  name?: string;
  options?: Options;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const { status, pending, show } = useProjector();
  const showing = useShowing(view, itemId) !== null;
  if (!status) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {showing ? (
        <>
          <p className="inline-flex min-h-9 items-center gap-1.5 text-sm font-semibold text-ok">
            <MonitorCheck aria-hidden="true" className="size-4" />
            On the projector
          </p>
          {children}
        </>
      ) : (
        <button type="button" disabled={pending || disabled} onClick={() => show(view, itemId, options)} className={button({ variant: "secondary", size: "sm" })}>
          <MonitorPlay aria-hidden="true" />
          Show on projector
          {name && <span className="sr-only"> {name}</span>}
        </button>
      )}
    </div>
  );
}

function Toggle({ on, onClick, Icon, children }: { on: boolean; onClick: () => void; Icon: typeof Cloud; children: ReactNode }) {
  const { pending } = useProjector();
  return (
    <button type="button" aria-pressed={on} disabled={pending} onClick={onClick} className={button({ variant: on ? "primary" : "secondary", size: "sm" })}>
      <Icon aria-hidden="true" />
      {children}
    </button>
  );
}

/** A poll on the projector: its results when you choose (a closed one opens on them). */
export function PollOnProjector({ pollId, question, closed }: { pollId: string; question: string; closed: boolean }) {
  const { show } = useProjector();
  const now = useShowing("poll", pollId);
  return (
    <ShowOnProjector view="poll" itemId={pollId} name={question} options={{ results: closed }}>
      <Toggle on={!!now?.show_results} Icon={BarChart3} onClick={() => show("poll", pollId, { results: !now?.show_results })}>
        Show results
      </Toggle>
    </ShowOnProjector>
  );
}

/** A question on the projector: the answers you tapped Show, as a list or a word cloud. */
export function QuestionOnProjector({ questionId, text }: { questionId: string; text: string }) {
  const { show } = useProjector();
  const now = useShowing("question", questionId);
  const list = !!now?.show_results && !now.word_cloud;
  const cloud = !!now?.show_results && now.word_cloud;
  return (
    <ShowOnProjector view="question" itemId={questionId} name={text}>
      <Toggle on={list} Icon={List} onClick={() => show("question", questionId, { results: !list })}>
        Shown answers
      </Toggle>
      <Toggle on={cloud} Icon={Cloud} onClick={() => show("question", questionId, { results: !cloud, cloud: !cloud })}>
        Word cloud
      </Toggle>
    </ShowOnProjector>
  );
}

/** A wheel on the projector, spun from here. The winner shows here once the wheel has stopped there. */
export function WheelOnProjector({ wheelId, name }: { wheelId: string; name: string }) {
  const { eventId, pending, run, show, status } = useProjector();
  const now = useShowing("raffle", wheelId);
  const on = !!status && projectorIsOn(status);
  const draw = now?.draw_id ?? null;
  const wait = now?.draw_id && now.spin_age_ms !== null ? winnerAfterMs(!!now.spin_epic) - now.spin_age_ms : 0;
  const [seen, setSeen] = useState<string | null>(null);
  const [fullName, setFullName] = useState<{ draw: string; name: string } | null>(null);
  const noted = useRef<string | null>(null);

  useEffect(() => {
    if (!draw || seen === draw) return;
    const t = setTimeout(() => setSeen(draw), Math.max(0, wait));
    return () => clearTimeout(t);
  }, [draw, wait, seen]);
  // Seen by the room (only if a projector is on): the draws list can have it.
  useEffect(() => {
    if (!seen || !on || noted.current === seen) return;
    noted.current = seen;
    void attempt(() => projectorWinnerSeen(seen));
  }, [seen, on]);

  const stopped = !!draw && seen === draw;
  const spinning = !!draw && !stopped;
  const epic = !!now?.epic;
  return (
    <div className="space-y-3">
      <ShowOnProjector view="raffle" itemId={wheelId} name={name}>
        <button type="button" role="switch" aria-checked={epic} disabled={pending || spinning} onClick={() => show("raffle", wheelId, { epic: !epic })} className={button({ variant: "secondary", size: "sm", className: epic ? "border-maize/70 text-maize" : "" })}>
          <Flame aria-hidden="true" />
          Epic {epic ? "on" : "off"}
        </button>
      </ShowOnProjector>
      {now && (
        <div className="rounded-xl border border-line/70 bg-bg-2/60 p-4">
          <div aria-live="polite">
            {spinning ? (
              <p className="font-semibold text-fg">Spinning on the projector…</p>
            ) : stopped ? (
              <p className="text-fg-2">
                Winner: <strong className="text-lg text-maize">{fullName?.draw === draw ? fullName.name : now.draw_name}</strong>
              </p>
            ) : (
              <p className="text-sm text-fg-2">{on ? "Ready. The wheel turns on the projector when you spin." : "Open the projector first, so the room sees the wheel."}</p>
            )}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={pending || spinning || !on} onClick={() => run(() => spinOnProjector(eventId, wheelId, draw))} className={button({ className: "max-sm:flex-1" })}>
              <RotateCw aria-hidden="true" />
              {stopped ? "Spin again" : "Spin"}
            </button>
            {stopped && (
              <>
                <button type="button" disabled={pending || !on} onClick={() => run(() => spinOnProjector(eventId, wheelId, draw, true))} className={button({ variant: "secondary", className: "max-sm:flex-1" })}>
                  <UserX aria-hidden="true" />
                  Not here? Draw again
                </button>
                {fullName?.draw !== draw && (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() =>
                      run(async () => {
                        const res = await revealRaffleWinner(draw);
                        if (res.name) setFullName({ draw, name: res.name });
                        return { error: res.error };
                      })
                    }
                    className={button({ variant: "ghost", className: "max-sm:w-full" })}
                  >
                    Full name (only you see it)
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
