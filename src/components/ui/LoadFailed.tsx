"use client";

import { RotateCcw } from "lucide-react";
import { button } from "./styles";

/** Where something should be that couldn't be read: say so, with a way to try again. */
export function LoadFailed({ className = "" }: { className?: string }) {
  return (
    <div role="alert" className={`flex flex-wrap items-center justify-center gap-3 rounded-xl border border-dashed border-line bg-bg-2/60 px-4 py-3 text-sm font-semibold text-fg ${className}`}>
      Couldn&apos;t load.
      <button type="button" onClick={() => window.location.reload()} className={button({ variant: "secondary", size: "sm" })}>
        <RotateCcw aria-hidden="true" />
        Try again
      </button>
    </div>
  );
}
