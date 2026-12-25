"use client";

import { Pencil, Trash2 } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { button, field } from "@/components/ui/styles";
import { attempt } from "@/lib/attempt";
import { WHEEL_NAME_MAX } from "@/lib/raffle";
import { useFocusBack } from "@/lib/use-focus-back";
import { deleteRaffleWheel, renameRaffleWheel } from "../actions";

/** Rename a wheel, or delete it while nobody has won it (the database refuses otherwise). */
export function RaffleWheelActions({ wheelId, name }: { wheelId: string; name: string }) {
  const [renaming, setRenaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const id = useId();
  const renameButton = useFocusBack(renaming);

  function run(action: () => Promise<{ error?: string }>, done?: () => void) {
    setError(null);
    start(async () => {
      const res = await attempt(action);
      if (res.error) setError(res.error);
      else done?.();
    });
  }

  return (
    <div className="space-y-2">
      {renaming ? (
        <form
          className="flex w-full flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const value = String(new FormData(e.currentTarget).get("name") ?? "");
            run(() => renameRaffleWheel(wheelId, value), () => setRenaming(false));
          }}
        >
          <label htmlFor={id} className="sr-only">
            New name for {name}
          </label>
          <input
            id={id}
            name="name"
            defaultValue={name}
            required
            maxLength={WHEEL_NAME_MAX}
            autoComplete="off"
            autoFocus
            className={`${field} min-h-11 w-56 flex-1 py-2`}
          />
          <button type="submit" disabled={pending} className={button({ size: "sm" })}>
            {pending ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            onClick={() => {
              setRenaming(false);
              setError(null);
            }}
            className={button({ variant: "ghost", size: "sm" })}
          >
            Cancel
          </button>
        </form>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <button
            ref={renameButton}
            type="button"
            onClick={() => setRenaming(true)}
            className={button({ variant: "ghost", size: "sm" })}
            aria-label={`Rename the ${name} wheel`}
          >
            <Pencil aria-hidden="true" />
            Rename
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              if (window.confirm(`Delete the "${name}" wheel?`)) run(() => deleteRaffleWheel(wheelId));
            }}
            className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-bad hover:bg-bad/10 disabled:opacity-60 [&_svg]:size-3.5"
            aria-label={`Delete the ${name} wheel`}
          >
            <Trash2 aria-hidden="true" />
            {pending ? "…" : "Delete"}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="max-w-sm text-sm font-semibold text-bad">
          {error}
        </p>
      )}
    </div>
  );
}
