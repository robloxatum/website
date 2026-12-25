"use client";

import { CircleCheck, Hand, X } from "lucide-react";
import { useState, useTransition } from "react";
import { button } from "@/components/ui/styles";
import type { MyPresence } from "@/lib/presence";
import { setMyPresence } from "./set-presence";

/** "Still here?": a roll call at an event you're checked in to, inside the live popup. */
export function RollCallCard({ row, sent, onSent, onClose }: { row: MyPresence; sent: boolean; onSent: () => void; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const answer = (here: boolean) => {
    setError(null);
    start(async () => {
      const problem = await setMyPresence(row.event_id, here, here ? onSent : onClose);
      if (problem) setError(problem);
    });
  };

  return (
    <div className="p-5 sm:p-6">
      <div className="flex items-start justify-between gap-3">
        <p className="flex items-center gap-2 text-xs font-semibold tracking-[0.15em] text-maize uppercase">
          <Hand aria-hidden="true" className="size-4" />
          Roll call · {row.event_title}
        </p>
        <button type="button" onClick={onClose} className={button({ variant: "ghost", size: "sm", className: "-mt-2 -mr-2 px-2" })} aria-label={sent ? "Close" : "Not now"}>
          <X aria-hidden="true" />
        </button>
      </div>
      <h2 id="roll-call-title" className="mt-2 text-2xl leading-snug text-fg">
        Still here?
      </h2>
      {sent ? (
        <div className="mt-5 space-y-4 text-center" role="status">
          <p className="flex items-center justify-center gap-2 font-display text-2xl font-extrabold text-ok">
            <CircleCheck aria-hidden="true" className="size-7" />
            Got it, you&apos;re here.
          </p>
          <button type="button" autoFocus onClick={onClose} className={button({ variant: "secondary", full: true })}>
            Done
          </button>
        </div>
      ) : (
        <div className="mt-2 space-y-4">
          <p className="text-fg-2">Teams are made from people who answer. Your attendance counts either way.</p>
          <button type="button" data-first disabled={pending} onClick={() => answer(true)} className={button({ size: "lg", full: true })}>
            <Hand aria-hidden="true" />
            {pending ? "Sending…" : "I'm here"}
          </button>
          <button type="button" disabled={pending} onClick={() => answer(false)} className={button({ variant: "secondary", full: true })}>
            I&apos;ve left
          </button>
          {error && (
            <p role="alert" className="text-sm font-semibold text-bad">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
