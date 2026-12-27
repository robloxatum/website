"use client";

import { BarChart3, MessageCircleQuestion } from "lucide-react";
import { button, card } from "@/components/ui/styles";
import { openWaiting, useWaiting } from "./waiting-store";

/** On Play: polls and questions closed with "Not now" that you can still answer. */
export function WaitingCards() {
  const items = useWaiting();
  if (!items.length) return null;
  return (
    <section aria-labelledby="still-open" className={`${card} mt-4 p-4`}>
      <h2 id="still-open" className="text-lg text-fg">
        Still open
      </h2>
      <ul className="mt-1 divide-y divide-line/40">
        {items.map((w) => {
          const Icon = w.kind === "poll" ? BarChart3 : MessageCircleQuestion;
          return (
            <li key={w.key} className="flex min-h-14 items-center gap-3 py-1.5">
              <Icon aria-hidden="true" className="size-5 shrink-0 text-maize" />
              <span className="min-w-0 flex-1 font-semibold break-words text-fg">{w.text}</span>
              <button type="button" aria-haspopup="dialog" aria-label={`${w.kind === "poll" ? "Vote" : "Answer"}: ${w.text}`} onClick={() => openWaiting(w.key)} className={button({ size: "sm", className: "shrink-0" })}>
                {w.kind === "poll" ? "Vote" : "Answer"}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
