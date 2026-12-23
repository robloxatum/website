import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

/** A section's one-line summary, with the full explanation behind "How it works". */
export function SectionIntro({ about, summary, children }: { about: string; summary: string; children: ReactNode }) {
  return (
    <div className="mb-3 text-sm text-fg-2 sm:flex sm:flex-wrap sm:items-center sm:gap-x-4">
      <p>{summary}</p>
      <details className="group sm:open:basis-full">
        <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 font-semibold text-fg hover:text-maize [&::-webkit-details-marker]:hidden">
          How it works<span className="sr-only">: {about}</span>
          <ChevronDown aria-hidden="true" className="size-4 transition-transform group-open:rotate-180" />
        </summary>
        <p className="max-w-3xl pb-1">{children}</p>
      </details>
    </div>
  );
}
