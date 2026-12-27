"use client";

import { Trophy } from "lucide-react";
import { button, card } from "@/components/ui/styles";
import type { MyWin } from "@/lib/raffle-wins";
import { useMyWins } from "./wins-store";

/** "You won!", inside the live popup. */
export function WinPopupCard({ win, onClose }: { win: MyWin; onClose: () => void }) {
  return (
    <div className="space-y-5 p-6 text-center">
      <div className="space-y-2">
        <Trophy aria-hidden="true" className="mx-auto size-14 text-maize" />
        <h2 id="raffle-win-title" className="text-4xl text-maize">
          You won!
        </h2>
        <p className="font-display text-2xl leading-snug font-bold break-words text-fg">{win.prize}</p>
        <p className="text-sm break-words text-fg-2">{win.event_title} raffle</p>
      </div>
      <p className="text-lg text-fg">Find an officer to claim your prize.</p>
      <button type="button" data-first onClick={onClose} className={button({ size: "lg", full: true })}>
        Got it
      </button>
    </div>
  );
}

/** On Play: the same, for the rest of the event, to show an officer. */
export function MyWins() {
  const wins = useMyWins();
  if (!wins.length) return null;
  return (
    <ul aria-label="Raffle wins" className="mb-4 space-y-4">
      {wins.map((w) => (
        <li key={w.draw_id} className={`${card} flex items-start gap-4 border-maize/60 p-4`}>
          <Trophy aria-hidden="true" className="mt-0.5 size-8 shrink-0 text-maize" />
          <div className="min-w-0">
            <h2 className="text-lg break-words text-fg">You won {w.prize}!</h2>
            <p className="text-sm break-words text-fg-2">{w.event_title}. Find an officer to claim your prize.</p>
          </div>
        </li>
      ))}
    </ul>
  );
}
