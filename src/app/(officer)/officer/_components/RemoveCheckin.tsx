"use client";

import { useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import { button, field } from "@/components/ui/styles";
import { attempt } from "@/lib/attempt";
import { removeCheckin } from "../actions";

/** "Remove" on a real check-in (owner only; the database enforces it): asks why, and it's logged. */
export function RemoveCheckin({ eventId, userId, name }: { eventId: string; userId: string; name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={button({ variant: "secondary", size: "sm" })}>
        Remove<span className="sr-only"> {name}</span>
      </button>
      {open && <RemoveDialog eventId={eventId} userId={userId} name={name} onClose={() => setOpen(false)} />}
    </>
  );
}

function RemoveDialog({ eventId, userId, name, onClose }: { eventId: string; userId: string; name: string; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();

  // Closed on the way out too: Next keeps visited pages mounted but hidden, and
  // an open modal would make the next page inert.
  useLayoutEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);

  const cancel = () => {
    if (!pending) onClose();
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby={`${id}-title`}
      onCancel={(e) => {
        e.preventDefault(); // Esc: Cancel, handled here so React state stays in step
        cancel();
      }}
      className="m-auto w-[min(92vw,30rem)] rounded-2xl border border-line bg-surface p-5 text-left text-fg shadow-lift backdrop:bg-black/70 sm:p-6"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (reason.trim().length < 3) return setError("Give a reason (3 to 300 characters).");
          setError(null);
          start(async () => {
            const res = await attempt(() => removeCheckin(eventId, userId, reason));
            if (res.error) return setError(res.error);
            dialog.current?.close();
            document.getElementById("attendance-heading")?.focus();
            onClose();
          });
        }}
      >
        <h3 id={`${id}-title`} className="text-lg break-words whitespace-normal text-fg">
          Remove {name}&apos;s check-in?
        </h3>
        <p id={`${id}-note`} className="mt-1 text-sm whitespace-normal text-fg-2">
          Attendance is used for university verification. This is logged with your name and the reason, and the log can&apos;t be changed.
        </p>
        <label htmlFor={`${id}-reason`} className="mt-4 block text-sm font-semibold text-fg">
          Reason
        </label>
        <textarea
          id={`${id}-reason`}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={300}
          rows={3}
          required
          aria-describedby={`${id}-note`}
          className={`${field} mt-1.5 resize-y`}
        />
        {error && (
          <p role="alert" className="mt-2 text-sm font-semibold text-bad">
            {error}
          </p>
        )}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={cancel} disabled={pending} className={button({ variant: "secondary" })}>
            Cancel
          </button>
          <button type="submit" disabled={pending} className={button({ variant: "danger" })}>
            {pending ? "Removing…" : "Remove check-in"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
