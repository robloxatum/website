"use client";

import { Lock, Star } from "lucide-react";
import { starLabel, type PollKind } from "@/lib/live-polls";
import { checkinHost, checkinUrlWith, useCheckinQr } from "./checkin-live";
import { CodeTiles } from "./CodeTiles";

// The parts of a live poll or question on a projector that need no data of
// their own: the Present pages and the projector window both use them.

/** The poll or question's column, beside (phones: under) the check-in strip. */
export const ITEM_COLUMN = "flex-1 border-line/60 max-sm:border-t max-sm:pt-3 sm:h-full sm:border-l sm:pl-10";

/** The check-in QR and code (no `code`: `closedText`), how to answer (until the question or poll is `over`), and the count (null: hidden). */
export function CheckinStrip({ code, checkinUrl: baseUrl, closedText, count, bump = 0, over }: {
  code: string | null;
  checkinUrl: string;
  closedText: string;
  count: number | null;
  /** Goes up with each new check-in, for a pop. */
  bump?: number;
  over: boolean;
}) {
  const checkinUrl = checkinUrlWith(baseUrl, code);
  const qr = useCheckinQr(checkinUrl);
  const open = !!code;
  const host = checkinHost(baseUrl);

  return (
    <div className="flex items-center gap-3 sm:flex-col sm:gap-5 sm:text-center">
      {open ? (
        <div className="w-24 shrink-0 rounded-xl bg-white p-1 shadow-[0_20px_60px_-30px_rgb(0_0_0/0.8)] sm:w-full sm:max-w-[22rem] sm:rounded-3xl sm:p-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- local data: URL */}
          {qr ? <img src={qr} alt={`QR code for ${checkinUrl}`} className="aspect-square w-full [image-rendering:pixelated]" /> : <div className="aspect-square w-full" />}
        </div>
      ) : (
        <p className="flex shrink-0 items-center gap-2 rounded-2xl bg-maize px-3 py-2 font-display text-base font-extrabold text-navy sm:gap-3 sm:px-5 sm:py-4 sm:text-2xl xl:text-3xl">
          <Lock aria-hidden="true" className="size-5 sm:size-8" />
          {closedText}
        </p>
      )}

      <div className="flex min-w-0 flex-col gap-1.5 sm:items-center sm:gap-4">
        {open && code && (
          <CodeTiles
            code={code}
            className="gap-1.5 sm:gap-2"
            tileClassName="size-8 rounded-md text-xl shadow-[0_3px_0_0_#8a6f05] sm:size-16 sm:rounded-xl sm:text-5xl sm:shadow-[0_6px_0_0_#8a6f05]"
          />
        )}
        <p className="text-xs leading-snug text-fg-2 sm:text-xl" data-testid="presenter-directions">
          {over ? (
            <>
              Check in at <span className="font-bold break-words text-maize">{host}</span>.
            </>
          ) : (
            <>
              <span className="font-semibold text-fg">Answer on your phone:</span> open <span className="font-bold break-words text-maize">{host}</span>.{" "}
              Already checked in? It pops up automatically.
            </>
          )}
        </p>
        {/* Hidden: gone from the page, like on the Present page. */}
        {count !== null && (
          <p className="text-xs text-fg-2 sm:text-2xl" aria-live="polite" data-testid="checkin-count">
            <span key={bump} className="inline-block animate-pop font-display font-extrabold text-maize">
              {count}
            </span>{" "}
            checked in
          </p>
        )}
      </div>
    </div>
  );
}

/** The small line over the title: event, kind and state. */
export function Kicker({ eventTitle, kind, status }: { eventTitle: string; kind: string; status: "Open" | "Closed" | "Not open yet" | null }) {
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-2 sm:text-2xl">
      <span>
        {eventTitle} <span className="text-fg-3">· {kind}</span>
      </span>
      {status && (
        <span
          className={`rounded-full border px-2.5 py-0.5 text-xs font-bold sm:px-3 sm:text-lg ${
            status === "Open" ? "border-ok/50 bg-ok/10 text-ok" : status === "Closed" ? "border-bad/50 bg-bad/10 text-bad" : "border-line bg-bg-2 text-fg-2"
          }`}
        >
          {status}
        </span>
      )}
    </p>
  );
}

/** The title: a step smaller while results are on, to give them the room. */
export const itemTitle = (shown: boolean) =>
  `mt-1 font-display text-2xl leading-tight font-extrabold break-words text-maize sm:mt-2 ${shown ? "sm:text-4xl xl:text-5xl" : "sm:text-5xl xl:text-6xl"}`;


/** The options with no counts. A quiz's correct option is never marked here. Rating: 1–5 stars. */
export function Options({ kind, options }: { kind: PollKind; options: { position: number; text: string }[] }) {
  return (
    <ul className="grid gap-1.5 sm:grid-cols-2 sm:gap-4" aria-label="Options">
      {options.map((o) => (
        <li
          key={o.position}
          className="flex items-center justify-center rounded-2xl border border-line bg-surface px-3 py-2 text-center font-display text-lg leading-snug font-extrabold break-words text-fg sm:rounded-3xl sm:px-6 sm:py-5 sm:text-4xl"
        >
          {kind === "rating" ? (
            <span role="img" aria-label={starLabel(o.position)} className="inline-flex text-maize">
              {Array.from({ length: o.position }, (_, i) => (
                <Star key={i} aria-hidden="true" className="size-6 fill-current sm:size-10" />
              ))}
            </span>
          ) : (
            <span className="min-w-0">{o.text}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
