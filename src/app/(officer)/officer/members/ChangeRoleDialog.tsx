"use client";

import { useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import { button } from "@/components/ui/styles";
import { attempt } from "@/lib/attempt";
import { ROLE_NAMES, ROLES, type Role, roleOf } from "@/lib/roles";
import type { MemberRow } from "@/lib/types";
import { setMemberRole } from "../actions";

const ABOUT: Record<Role, string> = {
  member: "No officer access.",
  committee: "A title only. Same access as a member. Can't win raffles unless a wheel includes them.",
  officer: "Sees codes, attendance and all members. Can't win raffles unless a wheel includes them.",
  director: "Same access as an officer, with the Director title.",
};

/** Pick a member's role and confirm it (owner only; the database enforces it). Mounted only while open. */
export function ChangeRoleDialog({ member, onClose }: { member: MemberRow; onClose: () => void }) {
  const current = roleOf(member);
  const [role, setRole] = useState<Role>(current);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const name = member.full_name || member.uniqname;

  // Focus lands on the current role and goes back to "Change role" on close.
  // Closed on the way out too: Next keeps visited pages mounted but hidden,
  // and an open modal would make the next page inert.
  useLayoutEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    d?.querySelector<HTMLInputElement>("input:checked")?.focus();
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
      className="m-auto w-[min(92vw,28rem)] rounded-2xl border border-line bg-surface p-5 text-fg shadow-lift backdrop:bg-black/70 sm:p-6"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          start(async () => {
            const res = await attempt(() => setMemberRole(member.id, role));
            if (res.error) return setError(res.error);
            onClose();
          });
        }}
      >
        <fieldset disabled={pending}>
          <legend id={`${id}-title`} className="text-lg font-bold break-words text-fg">
            Change {name}&apos;s role
          </legend>
          <p className="mt-1 text-sm text-fg-2">{member.uniqname}@umich.edu</p>
          <div className="mt-4 space-y-2">
            {ROLES.map((r) => (
              <label
                key={r}
                className="flex cursor-pointer items-start gap-3 rounded-xl border border-line p-3 has-checked:border-maize has-checked:bg-maize/10"
              >
                <input
                  type="radio"
                  name="role"
                  value={r}
                  checked={role === r}
                  onChange={() => setRole(r)}
                  aria-labelledby={`${id}-${r}-name`}
                  aria-describedby={`${id}-${r}`}
                  className="mt-1 size-4 shrink-0 accent-maize"
                />
                <span className="text-sm">
                  <span id={`${id}-${r}-name`} className="font-semibold text-fg">
                    {ROLE_NAMES[r]}
                    {r === current && <span className="font-normal text-fg-2"> (now)</span>}
                  </span>
                  <span id={`${id}-${r}`} className="block text-fg-2">
                    {ABOUT[r]}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <p className="mt-3 text-sm text-fg-2">This doesn&apos;t put anyone on the public site. It&apos;s recorded in the activity log.</p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={cancel} disabled={pending} className={button({ variant: "secondary" })}>
            Cancel
          </button>
          <button type="submit" disabled={pending || role === current} className={button()}>
            {pending ? "Saving…" : role === current ? "Pick a new role" : `Make ${ROLE_NAMES[role]}`}
          </button>
        </div>
        {error && (
          <p role="alert" className="mt-3 text-sm font-semibold text-bad">
            {error}
          </p>
        )}
      </form>
    </dialog>
  );
}
