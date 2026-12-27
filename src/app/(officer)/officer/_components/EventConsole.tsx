"use client";

import { ClipboardList, Gamepad, RefreshCw, WifiOff } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useCheckinLive } from "@/components/present/checkin-live";
import { button } from "@/components/ui/styles";
import { useLiveFailing } from "@/lib/read-panel";
import { isEventTab, type EventTabId } from "@/lib/event-tabs";
import type { ProjectorStatus } from "@/lib/projector";
import type { OfficerEvent } from "@/lib/types";
import type { CheckinFlags } from "../actions";
import { CapacityMeter } from "./CapacityMeter";
import { EventRemote, type RemoteData } from "./EventRemote";
import { ProjectorBar, ProjectorProvider } from "./Projector";
import { CheckinToggleView, useCheckinFlags } from "./CheckinControls";

export type EventTab = { id: EventTabId; label: string; icon: ReactNode; count?: number; content: ReactNode };

type Live = ReturnType<typeof useCheckinFlags> & { count: number };
const LiveContext = createContext<Live | null>(null);

/** Phones have room for the five event tabs; these two share one, "Manage". */
const MANAGE: EventTabId[] = ["attendance", "details"];

/**
 * The officer event page below its title: a bar that stays at the top (check-in
 * state, live count, the remote, tabs) and one section at a time. The tab is in
 * the URL (?tab=raffle), so refreshing and coming back from the projector keep
 * it. Every section stays mounted, so half-typed forms and live updates survive
 * a switch.
 */
export function EventConsole({
  eventId,
  startsAt,
  projector,
  state,
  initialFlags,
  initialCount,
  defaultTab,
  saved,
  tabs,
  remote,
}: {
  eventId: string;
  startsAt: string;
  /** What the projector shows, so its bar is there from the start. Null: couldn't be read. */
  projector: ProjectorStatus | null;
  state: OfficerEvent["state"];
  initialFlags: CheckinFlags;
  initialCount: number;
  defaultTab: EventTabId;
  /** Just created or saved: Details, where the form and its "Saved!" are. */
  saved: boolean;
  tabs: EventTab[];
  /** What the remote starts with. */
  remote: RemoteData;
}) {
  const live = useCheckinFlags(eventId, initialFlags, startsAt);
  const { count } = useCheckinLive(eventId, initialCount, live.setFlags);
  // Fresh check-in settings from the server (after an edit) replace the ones here.
  const fromServer = `${initialFlags.state}-${initialFlags.checkin_open}-${initialFlags.checkin_reopened_until}-${initialFlags.ends_at}`;
  const [seen, setSeen] = useState(fromServer);
  if (seen !== fromServer) {
    setSeen(fromServer);
    live.setFlags(initialFlags);
  }

  // The first default sticks: the page doesn't jump to another tab when the event starts or ends.
  const [landing] = useState(defaultTab);
  const param = useSearchParams().get("tab");
  // The remote is a section of its own (?tab=remote), opened from the bar instead of a tab.
  const onRemote = param === "remote" && state === "active";
  const active: EventTabId | null = onRemote ? null : isEventTab(param) ? param : saved ? "details" : landing;

  // Someone checked in since the list was loaded: reload it while it's on screen.
  const router = useRouter();
  const listStale = active === "attendance" && count !== initialCount;
  useEffect(() => {
    if (!listStale) return;
    const t = setTimeout(() => router.refresh(), 1000);
    return () => clearTimeout(t);
  }, [listStale, count, router]);

  const top = useRef<HTMLDivElement>(null);
  function open(e: React.MouseEvent, id: EventTabId | "remote") {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return; // new tab or window
    e.preventDefault();
    go(id);
  }
  function go(id: EventTabId | "remote") {
    window.history.replaceState(null, "", `?tab=${id}`);
    // Scrolled down in the last section: start the next one at its top.
    const el = top.current;
    if (el && el.getBoundingClientRect().top < 64) el.scrollIntoView({ block: "start", behavior: "instant" });
  }

  const tabLink = "relative flex min-h-13 flex-auto flex-col items-center justify-center gap-1 px-1 text-xs font-semibold whitespace-nowrap transition-colors xl:min-h-12 xl:flex-none xl:flex-row xl:gap-2 xl:px-3.5 xl:text-[15px] [&_svg]:size-5 [&_svg]:shrink-0";
  const tone = (on: boolean) =>
    on
      ? "text-maize after:absolute after:inset-x-1 after:bottom-0 after:h-[3px] after:rounded-t after:bg-maize"
      : "text-fg-2 hover:text-fg";
  const inManage = active !== null && MANAGE.includes(active);

  return (
    <LiveContext value={{ ...live, count }}>
      <ProjectorProvider eventId={eventId} initial={projector}>
      <div ref={top} className="scroll-mt-[calc(4rem+env(safe-area-inset-top,0px))]" />
      {/* Not sticky on very short screens (a phone on its side), where it would cover most of the page. */}
      <div className="z-20 -mx-4 border-b border-line/70 bg-bg px-4 pt-2 [@media(min-height:500px)]:sticky [@media(min-height:500px)]:top-[calc(4rem+env(safe-area-inset-top,0px))]">
        <div className="flex items-center justify-between gap-3">
          <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-sm font-semibold text-fg-2">
            <span className={`inline-flex items-center gap-1.5 ${live.isOpen && state === "active" ? "text-ok" : ""}`}>
              <span aria-hidden="true" className={`size-2 rounded-full ${live.isOpen && state === "active" ? "bg-ok" : "bg-fg-3"}`} />
              {state === "active" ? `Check-in ${live.isOpen ? "open" : "closed"}` : state === "cancelled" ? "Cancelled" : "Archived"}
            </span>
            <span aria-hidden="true" className="max-[379px]:hidden">·</span>
            <span className="tabular-nums" data-testid="live-count">{count} checked in</span>
          </p>
          {state === "active" && (
            <a href="?tab=remote" onClick={(e) => open(e, "remote")} aria-current={onRemote ? "page" : undefined} className={button({ variant: onRemote ? "secondary" : "primary", size: "sm", className: `shrink-0 ${onRemote ? "border-maize! text-maize!" : ""}` })}>
              <Gamepad aria-hidden="true" />
              Remote
            </a>
          )}
        </div>
        <nav aria-label="Event sections" className="mt-1 flex max-md:-mx-3">
          {tabs.map((t) => (
            <a
              key={t.id}
              href={`?tab=${t.id}`}
              onClick={(e) => open(e, t.id)}
              aria-current={t.id === active ? "page" : undefined}
              className={`${tabLink} ${tone(t.id === active)} ${MANAGE.includes(t.id) ? "max-md:hidden" : ""} ${t.id === MANAGE[0] ? "xl:ml-3 xl:before:absolute xl:before:inset-y-3 xl:before:-left-1.5 xl:before:w-px xl:before:bg-line" : ""}`}
            >
              {t.icon}
              {t.label}
              {!!t.count && <span className="text-fg-3 tabular-nums max-xl:hidden">{t.id === "attendance" ? count : t.count}</span>}
            </a>
          ))}
          <a
            href={`?tab=${MANAGE[0]}`}
            onClick={(e) => open(e, inManage && active ? active : MANAGE[0])}
            aria-current={inManage ? "true" : undefined}
            className={`${tabLink} ${tone(inManage)} md:hidden`}
          >
            <ClipboardList aria-hidden="true" />
            Manage<span className="sr-only"> the event: attendance and details</span>
          </a>
        </nav>
      </div>

      <StaleNotice />
      {state === "active" && !onRemote && <ProjectorBar />}

      {/* Phones: the two sections under "Manage". */}
      {inManage && (
        <nav aria-label="Manage the event" className="mt-4 grid grid-cols-2 rounded-xl border border-line/70 bg-bg-2 p-1 md:hidden">
          {tabs
            .filter((t) => MANAGE.includes(t.id))
            .map((t) => (
              <a
                key={t.id}
                href={`?tab=${t.id}`}
                onClick={(e) => open(e, t.id)}
                aria-current={t.id === active ? "page" : undefined}
                className={`flex min-h-11 items-center justify-center rounded-lg text-sm font-semibold ${t.id === active ? "bg-elevated text-fg" : "text-fg-2 hover:text-fg"}`}
              >
                {t.label}
              </a>
            ))}
        </nav>
      )}

      {onRemote && (
        <div data-event-tab="remote" className="pt-4 [&_:is(a,button,input,select)]:scroll-mt-52">
          <EventRemote eventId={eventId} initial={remote} openTab={go} />
        </div>
      )}
      {tabs.map((t) => (
        <div
          key={t.id}
          hidden={t.id !== active}
          data-event-tab={t.id}
          // Controls reached with the keyboard scroll to below the bar, not under it.
          className="space-y-8 pt-5 sm:pt-6 [&_:is(a,button,input,select,textarea,summary,[tabindex])]:scroll-mt-52"
        >
          {t.content}
        </div>
      ))}
      </ProjectorProvider>
    </LiveContext>
  );
}

/** Something here can't get new data: say so, instead of quietly showing old numbers. */
function StaleNotice() {
  const failing = useLiveFailing();
  return (
    <div role="status" className="empty:hidden">
      {failing && (
        <p className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-maize/50 bg-maize/10 px-4 py-2 text-sm font-semibold text-fg">
          <WifiOff aria-hidden="true" className="size-4 shrink-0 text-maize" />
          <span className="min-w-0 flex-1">Live updates aren&apos;t working. Reload to see changes.</span>
          <button type="button" onClick={() => window.location.reload()} className={button({ variant: "secondary", size: "sm" })}>
            <RefreshCw aria-hidden="true" />
            Reload
          </button>
        </p>
      )}
    </div>
  );
}

function useLive() {
  const live = useContext(LiveContext);
  if (!live) throw new Error("Use inside EventConsole");
  return live;
}

/** Open or close check-in, or make the event run longer, in step with the bar. */
export function LiveCheckinToggle() {
  return <CheckinToggleView {...useLive()} withExtend />;
}

/** How many are checked in, live. */
export function useLiveCount() {
  return useLive().count;
}

/** "12 checked in" (with a meter if there's a capacity), live. */
export function LiveCapacity({ capacity }: { capacity: number | null }) {
  return <CapacityMeter count={useLive().count} capacity={capacity} />;
}
