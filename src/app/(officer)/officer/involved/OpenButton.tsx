"use client";

import { DoorClosed, DoorOpen } from "lucide-react";
import { useState, useTransition } from "react";
import { button } from "@/components/ui/styles";
import { attempt } from "@/lib/attempt";
import { setInvolvedOpen } from "./actions";

export function OpenButton({ open }: { open: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="max-sm:w-full">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await attempt(() => setInvolvedOpen(!open));
            setError(r.error ?? null);
          })
        }
        className={button({ variant: open ? "secondary" : "primary", className: "max-sm:w-full" })}
      >
        {open ? <DoorClosed aria-hidden="true" /> : <DoorOpen aria-hidden="true" />}
        {pending ? "Saving…" : open ? "Close the form" : "Open the form"}
      </button>
      {error && (
        <p role="alert" className="mt-2 text-sm font-semibold text-bad">
          {error}
        </p>
      )}
    </div>
  );
}
