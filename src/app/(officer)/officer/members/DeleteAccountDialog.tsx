"use client";

import { Trash2 } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import { button } from "@/components/ui/styles";
import { attempt } from "@/lib/attempt";
import type { MemberRow } from "@/lib/types";
import { deleteMemberAccount } from "../actions";

/**
 * The confirm step for "Delete account" (owner only; the database enforces it):
 * says what's removed and what stays. Mounted only while confirming.
 */
export function DeleteAccountDialog({ member, onClose }: { member: MemberRow; onClose: (deleted: boolean) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const name = member.full_name || member.uniqname;

  // Focus lands on Cancel, the first button, and goes back to "Delete account"
  // on close. Closed on the way out too: Next keeps visited pages mounted but
  // hidden, and an open modal would make the next page inert.
  useLayoutEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);

  const cancel = () => {
    if (!pending) onClose(false);
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-body`}
      onCancel={(e) => {
        e.preventDefault(); // Esc: Cancel, handled here so React state stays in step
        cancel();
      }}
      className="m-auto w-[min(92vw,30rem)] rounded-2xl border border-line bg-surface p-5 text-fg shadow-lift backdrop:bg-black/70 sm:p-6"
    >
      <h2 id={`${id}-title`} className="text-lg break-words text-fg">
        Delete {name}&apos;s account?
      </h2>
      <div id={`${id}-body`} className="mt-2 space-y-3 text-sm text-fg-2">
        <p>{member.uniqname}@umich.edu</p>
        <p>
          <strong className="font-semibold text-fg">Removed:</strong> their nickname, Roblox username, RSVPs, notification
          devices, live-question answers, poll participation, team spots and skipped raffle draws
          {member.is_officer || member.club_title ? ", and their club role" : ""}. They won&apos;t be able to sign in to this site again.
        </p>
        <p>
          <strong className="font-semibold text-fg">Kept:</strong> their name, uniqname, email and event attendance stay in
          the club&apos;s records for university verification. Raffle wins stay as prize records, and votes they cast stay
          in poll totals with nothing linking them to the votes.
        </p>
        <p className="font-semibold text-fg">What&apos;s removed can&apos;t be brought back.</p>
      </div>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button type="button" onClick={cancel} disabled={pending} className={button({ variant: "secondary" })}>
          Cancel
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            setError(null);
            start(async () => {
              const res = await attempt(() => deleteMemberAccount(member.id));
              if (res.error) return setError(res.error);
              onClose(true);
            });
          }}
          className={button({ variant: "danger" })}
        >
          <Trash2 aria-hidden="true" />
          {pending ? "Deleting…" : "Yes, delete it"}
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm font-semibold text-bad">
          {error}
        </p>
      )}
    </dialog>
  );
}
