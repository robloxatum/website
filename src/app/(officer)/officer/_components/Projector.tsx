"use client";

import { BarChart3, Cloud, ExternalLink, Flame, List, Maximize, MonitorCheck, MonitorPlay, MonitorX, QrCode, RotateCw, Unplug, UserX } from "lucide-react";
import Link from "next/link";
import { createContext, useContext, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { button, field, label as labelStyle, switchInput } from "@/components/ui/styles";
import { attempt } from "@/lib/attempt";
import { shortName } from "@/lib/names";
import { projectorIsOn, VIEW_NAMES, winnerAfterMs, type ProjectorStatus, type ProjectorView } from "@/lib/projector";
import { usePanel } from "@/lib/read-panel";
import { formatTime } from "@/lib/time";
import { useAnnounceWin } from "@/lib/use-announce-win";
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
  clearError: () => void;
  reload: () => Promise<void>;
  show: (view: ProjectorView, itemId?: string | null, options?: Options) => void;
};
const ProjectorContext = createContext<Projector | null>(null);

/** What the event's projector shows, live, for every section of the officer event page. */
export function ProjectorProvider({ eventId, initial, children }: { eventId: string; initial: ProjectorStatus | null; children: ReactNode }) {
  const [status, setStatus] = useState(initial);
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
  return <ProjectorContext value={{ eventId, status, pending, error, run, show, reload, clearError: () => setError(null) }}>{children}</ProjectorContext>;
}

export function useProjector() {
  const p = useContext(ProjectorContext);
  if (!p) throw new Error("Use inside ProjectorProvider");
  return p;
}

/** Is this what the projector shows now? */
function useShowing(view: ProjectorView, itemId: string | null) {
  const p = useProjector().status?.projector;
  return p?.view === view && p.item_id === itemId ? p : null;
}

/** The old way: the same thing full screen on whatever device this is, with no projector window. */
export function OpenOnDevice({ href, name }: { href: string; name: string }) {
  return (
    <Link href={href} className={button({ variant: "ghost", size: "sm" })}>
      <Maximize aria-hidden="true" />
      Open on this device<span className="sr-only"> {name}</span>
    </Link>
  );
}

/** What the projector shows, on every section, with the way back to the QR and to its settings. */
export function ProjectorBar() {
  const { status, pending, error, show } = useProjector();
  // The first read failed: the bar's place, kept until the next one works.
  if (!status) return <div className="mt-3 min-h-[3.875rem] rounded-xl border border-line/70 bg-bg-2" data-testid="projector-bar" />;
  const p = status.projector;
  const view = p?.view ?? "idle";
  const on = projectorIsOn(status);
  return (
    <div className="mt-3 rounded-xl border border-line/70 bg-bg-2 px-3 py-2" data-testid="projector-bar">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="flex min-w-0 flex-1 basis-36 items-start gap-2 text-sm text-fg-2" role="status">
          {on ? <MonitorCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-ok" /> : <MonitorX aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-fg-3" />}
          <span className="min-w-0">
            {on ? (
              <>
                Projector: <strong className="font-semibold text-fg">{VIEW_NAMES[view]}</strong>
                {p?.timer?.big && " (behind the timer)"}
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
          <ProjectorButton />
        </span>
      </div>
      {error && (
        <p role="alert" className="pb-1 text-sm font-semibold text-bad">
          {error}
        </p>
      )}
    </div>
  );
}

/** "Projector": opens its settings. `primary` while none is open, on the remote. */
export function ProjectorButton({ primary = false }: { primary?: boolean }) {
  const { eventId, status, clearError } = useProjector();
  const [open, setOpen] = useState(false);
  const on = !!status && projectorIsOn(status);
  return (
    <>
      <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)} className={button({ variant: primary ? "primary" : on ? "ghost" : "secondary", size: "sm", className: "shrink-0" })}>
        <MonitorPlay aria-hidden="true" />
        Projector
      </button>
      <ProjectorDialog
        eventId={eventId}
        open={open}
        onClose={() => {
          setOpen(false);
          clearError();
        }}
      />
    </>
  );
}

/** Open the projector on this computer, or pair another one; unpair; hide the count. */
function ProjectorDialog({ eventId, open, onClose }: { eventId: string; open: boolean; onClose: () => void }) {
  const { status, pending, error, run, reload } = useProjector();
  const [code, setCode] = useState("");
  // Pairing says how it went beside its own box, not at the end of the dialog.
  const [paired, setPaired] = useState<{ error?: string } | null>(null);
  const [pairing, startPairing] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const close = () => {
    setPaired(null);
    setCode("");
    onClose();
  };
  const screens = status?.screens ?? [];
  return (
    <ConfirmDialog
      open={open}
      title="Projector"
      onCancel={close}
      error={error}
      actions={
        <button type="button" onClick={close} className={button({ variant: "ghost", full: true })}>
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
          setPaired(null);
          startPairing(async () => {
            const res = await attempt(() => pairScreen(eventId, code));
            setPaired(res);
            if (res.error) input.current?.focus();
            else setCode("");
            await reload();
          });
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
            ref={input}
            id={`${eventId}-pair`}
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            maxLength={9}
            required
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-invalid={!!paired?.error}
            aria-describedby={`${eventId}-pair-hint ${eventId}-pair-result`}
            placeholder="ABCDEF"
            className={`${field} min-w-0 flex-1 font-bold tracking-[0.2em] uppercase`}
          />
          <button type="submit" disabled={pairing} className={button({ variant: "secondary" })}>
            Pair
          </button>
        </div>
        <div id={`${eventId}-pair-result`} className="mt-2 font-semibold empty:hidden">
          {paired && (paired.error ? <p role="alert" className="text-bad">{paired.error}</p> : <p role="status" className="text-ok">Screen paired. It shows what you pick.</p>)}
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
          className={switchInput}
        />
        <span className="font-semibold text-fg">Show how many are checked in</span>
      </label>
    </ConfirmDialog>
  );
}

/**
 * Switches the projector to this. While it's picked: says whether the room can
 * see it, with `children` as its controls. `inRemote`: only those, since the
 * remote says the rest.
 */
export function ShowOnProjector({ view, itemId = null, name, options, primary = false, inRemote = false, children }: {
  view: ProjectorView;
  itemId?: string | null;
  /** For screen readers, where a page has several. */
  name?: string;
  options?: Options;
  /** The main button here. */
  primary?: boolean;
  inRemote?: boolean;
  children?: ReactNode;
}) {
  const { status, pending, show } = useProjector();
  const showing = useShowing(view, itemId) !== null;
  if (!status) return null;
  const on = projectorIsOn(status);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {showing ? (
        <>
          {!inRemote && (
            <p className={`inline-flex min-h-9 items-center gap-1.5 text-sm font-semibold ${on ? "text-ok" : "text-fg-2"}`}>
              {on ? <MonitorCheck aria-hidden="true" className="size-4" /> : <MonitorX aria-hidden="true" className="size-4" />}
              {on ? "On the projector" : "Will show when the projector opens"}
            </p>
          )}
          {children}
        </>
      ) : (
        <button type="button" disabled={pending} onClick={() => show(view, itemId, options)} className={button({ variant: primary ? "primary" : "secondary", size: "sm" })}>
          <MonitorPlay aria-hidden="true" />
          Show on projector
          {name && <span className="sr-only"> {name}</span>}
        </button>
      )}
    </div>
  );
}

function Toggle({ on, disabled, describedBy, onClick, Icon, children }: { on: boolean; disabled?: boolean; describedBy?: string; onClick: () => void; Icon: typeof Cloud; children: ReactNode }) {
  const { pending } = useProjector();
  return (
    <button type="button" aria-pressed={on} aria-describedby={describedBy} disabled={pending || disabled} onClick={onClick} className={button({ variant: on ? "primary" : "secondary", size: "sm" })}>
      <Icon aria-hidden="true" />
      {children}
    </button>
  );
}

/**
 * A poll on the projector: its results when you choose (a closed one opens on
 * them). `held`: they're kept back until voting closes, so there's nothing to show.
 */
export function PollOnProjector({ pollId, question, closed, held, primary, inRemote }: { pollId: string; question: string; closed: boolean; held: boolean; primary?: boolean; inRemote?: boolean }) {
  const { show } = useProjector();
  const now = useShowing("poll", pollId);
  return (
    <ShowOnProjector view="poll" itemId={pollId} name={question} options={{ results: closed }} primary={primary} inRemote={inRemote}>
      <Toggle on={!!now?.show_results} disabled={held && !now?.show_results} describedBy={held ? `held-${pollId}` : undefined} Icon={BarChart3} onClick={() => show("poll", pollId, { results: !now?.show_results })}>
        Show results
      </Toggle>
      {held && (
        <p id={`held-${pollId}`} className="text-sm text-fg-3">
          Results show once voting closes.
        </p>
      )}
    </ShowOnProjector>
  );
}

/** A question on the projector: the answers you tapped Show, as a list or a word cloud. */
export function QuestionOnProjector({ questionId, text, inRemote }: { questionId: string; text: string; inRemote?: boolean }) {
  const { show } = useProjector();
  const now = useShowing("question", questionId);
  const list = !!now?.show_results && !now.word_cloud;
  const cloud = !!now?.show_results && now.word_cloud;
  return (
    <ShowOnProjector view="question" itemId={questionId} name={text} primary inRemote={inRemote}>
      <Toggle on={list} Icon={List} onClick={() => show("question", questionId, { results: !list })}>
        Show picked answers
      </Toggle>
      <Toggle on={cloud} Icon={Cloud} onClick={() => show("question", questionId, { results: !cloud, cloud: !cloud })}>
        Word cloud
      </Toggle>
    </ShowOnProjector>
  );
}

/** A wheel on the projector, spun from here. The winner shows here once the wheel has stopped there. */
export function WheelOnProjector({ wheelId, name, inRemote }: { wheelId: string; name: string; inRemote?: boolean }) {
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
  useAnnounceWin(stopped ? draw : null);
  const spinning = !!draw && !stopped;
  const epic = !!now?.epic;
  return (
    <div className="space-y-3">
      <ShowOnProjector view="raffle" itemId={wheelId} name={name} primary inRemote={inRemote}>
        <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 px-1 text-sm font-semibold text-fg">
          <Flame aria-hidden="true" className="size-4 text-maize" />
          Epic mode
          <input type="checkbox" role="switch" checked={epic} disabled={pending || spinning} onChange={() => show("raffle", wheelId, { epic: !epic })} className={switchInput} />
        </label>
      </ShowOnProjector>
      {now && (
        <div className="rounded-xl border border-line/70 bg-bg-2/60 p-4">
          <div aria-live="polite">
            {spinning ? (
              <p className="font-semibold text-fg">Spinning on the projector…</p>
            ) : stopped ? (
              <p className="text-fg-2">
                Winner: <strong className="text-lg text-maize">{fullName?.draw === draw ? fullName.name : now.draw_name}</strong>
                <span className="block text-sm">Their phone says so in 2 minutes, or as soon as you spin again or show something else.</span>
              </p>
            ) : (
              <p className="text-sm text-fg-2">{on ? "Ready. The wheel turns on the projector when you spin." : "Open the projector first, so the room sees the wheel."}</p>
            )}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={pending || spinning || !on} onClick={() => run(() => spinOnProjector(eventId, wheelId))} className={button({ className: "max-sm:flex-1" })}>
              <RotateCw aria-hidden="true" />
              {stopped ? "Spin again" : "Spin"}
            </button>
            {stopped && (
              <>
                <button type="button" disabled={pending || !on} onClick={() => run(() => spinOnProjector(eventId, wheelId, draw))} className={button({ variant: "secondary", className: "max-sm:flex-1" })}>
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
