"use client";

import { Trash2 } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import { button } from "@/components/ui/styles";
import { currentSubscription } from "@/lib/push/browser";
import { deleteAccount } from "./actions";

/**
 * "Delete my account" → a confirm step saying what goes and what stays. The
 * database does the work (public.delete_my_account) and refuses the owner,
 * who sees why instead of a button.
 */
export function DeleteAccount({ isOwner, isOfficer }: { isOwner: boolean; isOfficer: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (confirming && !d.open) d.showModal(); // focus lands on Cancel, the first button
    if (!confirming && d.open) d.close();
  }, [confirming]);
  // Next keeps visited pages mounted but hidden: never leave a hidden modal open.
  useLayoutEffect(() => {
    const d = dialog.current;
    return () => d?.close();
  }, []);

  const cancel = () => {
    if (!pending) setConfirming(false);
  };

  function confirm() {
    setError(null);
    start(async () => {
      try {
        const res = await deleteAccount();
        setError(res.error);
      } catch (e) {
        // Success is a redirect to /login, which reaches us as a rejection for
        // Next to handle. Anything else (offline) means nothing is confirmed.
        const redirected = String((e as { digest?: unknown } | null)?.digest ?? "").startsWith("NEXT_REDIRECT");
        if (!redirected) return setError("Couldn't reach the site. Check your connection, then reload to see if it went through.");
        // Best effort: this browser drops its push subscription too. (The
        // database's copy is already deleted, so nothing can be sent to it.)
        await currentSubscription()
          .then((s) => s?.unsubscribe())
          .catch(() => {});
        throw e;
      }
    });
  }

  return (
    <section aria-labelledby={`${id}-heading`} className="rounded-2xl border border-bad/40 bg-bad/[0.06] p-5">
      <h2 id={`${id}-heading`} className="text-xl text-fg">
        Delete my account
      </h2>
      {isOwner ? (
        <p className="mt-1 text-sm text-fg-2">
          You&apos;re the club&apos;s owner on this site, so your account can&apos;t be deleted here. Make someone else the owner first.
        </p>
      ) : (
        <>
          <p className="mt-1 mb-4 text-sm text-fg-2">Removes your optional details and turns off your sign-in. Your name and event attendance stay in the club&apos;s records.</p>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setConfirming(true);
            }}
            className={button({ variant: "danger", size: "sm" })}
          >
            <Trash2 aria-hidden="true" />
            Delete my account
          </button>
        </>
      )}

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
        {confirming && (
          <>
            <h3 id={`${id}-title`} className="text-lg text-fg">
              Delete your account?
            </h3>
            <div id={`${id}-body`} className="mt-2 space-y-3 text-sm text-fg-2">
              <p>
                <strong className="font-semibold text-fg">Removed:</strong> your nickname, Roblox username, RSVPs,
                notification devices, live-question answers, poll participation, team spots and raffle draws (including
                wins){isOfficer ? ", and your officer role" : ""}. You won&apos;t be able to sign in to this site again.
              </p>
              <p>
                <strong className="font-semibold text-fg">Kept:</strong> your name, uniqname, email and event attendance
                stay in the club&apos;s records, so we can verify attendance with the university.
              </p>
              <p>Votes you cast stay in poll totals, with nothing linking them to you.</p>
              <p className="font-semibold text-fg">This can&apos;t be undone.</p>
            </div>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={cancel} disabled={pending} className={button({ variant: "secondary" })}>
                Cancel
              </button>
              <button type="button" onClick={confirm} disabled={pending} className={button({ variant: "danger" })}>
                <Trash2 aria-hidden="true" />
                {pending ? "Deleting…" : "Yes, delete it"}
              </button>
            </div>
            {error && (
              <p role="alert" className="mt-3 text-sm font-semibold text-bad">
                {error}
              </p>
            )}
          </>
        )}
      </dialog>
    </section>
  );
}
