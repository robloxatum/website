"use client";

import { DoorOpen, Hand } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { button, card } from "@/components/ui/styles";
import type { MyPresence } from "@/lib/presence";
import { useMyPresence } from "./presence-store";
import { setMyPresence } from "./set-presence";

/** On Play: "I'm leaving", the way back, and a roll call you haven't answered. */
export function PresenceCards() {
  const rows = useMyPresence();
  if (!rows.length) return null;
  return (
    <div className="mt-4 space-y-4">
      {rows.map((r) => (
        <PresenceCard key={r.event_id} row={r} showEvent={rows.length > 1} />
      ))}
    </div>
  );
}

function PresenceCard({ row, showEvent }: { row: MyPresence; showEvent: boolean }) {
  const [leaving, setLeaving] = useState(false);
  const [message, setMessage] = useState<{ bad: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const status = useRef<HTMLParagraphElement>(null);
  // The button that was tapped can be gone: focus the result, which also reads it out.
  useEffect(() => {
    if (message) status.current?.focus();
  }, [message]);

  const set = (here: boolean) => {
    setMessage(null);
    start(async () => {
      const problem = await setMyPresence(row.event_id, here);
      setMessage(problem ? { bad: true, text: problem } : { bad: false, text: here ? "You're marked as here." : "Thanks for coming!" });
    });
  };

  const text = {
    left: "You're marked as left, so you're not on a team or in raffle draws. Your attendance still counts.",
    waiting: "Roll call: are you still here?",
    no_answer: "You missed the roll call, so you won't be put on a team. Still here?",
    here: null,
    unknown: null,
  }[row.state];

  return (
    <section aria-label={`At ${row.event_title}`} data-testid="my-presence" className={`${card} space-y-3 p-4`}>
      {showEvent && <p className="font-semibold text-fg">{row.event_title}</p>}
      {row.state === "left" && <h2 className="text-lg text-fg">You&apos;ve left</h2>}
      {message && (
        <p ref={status} tabIndex={-1} className={`text-sm font-semibold outline-none ${message.bad ? "text-bad" : "text-ok"}`}>
          {message.text}
        </p>
      )}
      {text && <p className="text-sm text-fg-2">{text}</p>}
      {text ? (
        <button type="button" disabled={pending} onClick={() => set(true)} className={button({ full: true })}>
          <Hand aria-hidden="true" />
          {row.state === "left" ? "I'm back" : "I'm here"}
        </button>
      ) : (
        <button type="button" disabled={pending} onClick={() => setLeaving(true)} className={button({ variant: "secondary", full: true })}>
          <DoorOpen aria-hidden="true" />
          I&apos;m leaving
        </button>
      )}
      <ConfirmDialog
        open={leaving}
        title="Leaving the event?"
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
                set(false);
              }}
              className={button()}
            >
              I&apos;m leaving
            </button>
          </>
        }
      >
        <p>You come off your team and out of any raffle draws still to come. Your attendance still counts, and you can undo this.</p>
      </ConfirmDialog>
    </section>
  );
}
