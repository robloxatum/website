"use client";

import { RotateCcw, WifiOff } from "lucide-react";
import { createPortal } from "react-dom";
import { button } from "@/components/ui/styles";
import { useNoAnswer } from "@/lib/no-answer";

/**
 * "The server isn't answering": a button that has said "Saving…" for 15
 * seconds. The answer can still come (then this goes away); trying again
 * wouldn't help, because the next save waits for the stuck one.
 */
export function NoAnswerNotice() {
  if (!useNoAnswer()) return null;
  // Inside an open dialog: everything outside it can't be tapped.
  return createPortal(<Notice />, document.querySelector("dialog:modal") ?? document.body);
}

function Notice() {
  return (
    <div
      role="alert"
      className="fixed inset-x-3 top-[calc(0.75rem+env(safe-area-inset-top,0px))] z-[100] mx-auto flex max-w-xl flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-maize bg-surface p-3 text-left text-sm font-semibold text-fg shadow-lift"
    >
      <WifiOff aria-hidden="true" className="size-5 shrink-0 text-maize" />
      <p className="min-w-0 flex-1 basis-52">The server isn&apos;t answering, so this may not have saved. Reload and check before trying again.</p>
      <button type="button" onClick={() => window.location.reload()} className={button({ size: "sm" })}>
        <RotateCcw aria-hidden="true" />
        Reload
      </button>
    </div>
  );
}
