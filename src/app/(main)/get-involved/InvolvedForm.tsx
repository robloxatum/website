"use client";

import { Send, Trash2 } from "lucide-react";
import { useActionState, useState, useTransition } from "react";
import { Alert } from "@/components/ui/Alert";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { button, card, field, label } from "@/components/ui/styles";
import { attempt, attemptForm } from "@/lib/attempt";
import { submitKeepingFields } from "@/lib/form-submit";
import { WHY_MAX } from "@/lib/involved";
import { type InvolvedAnswerState, saveInvolvedAnswer, withdrawInvolvedAnswer } from "./actions";

export type Answer = { roles: string[]; why: string };

export function InvolvedForm({ roles, answer }: { roles: { id: string; name: string; blurb: string }[]; answer: Answer | null }) {
  const [state, action, pending] = useActionState<InvolvedAnswerState, FormData>(attemptForm(saveInvolvedAnswer), {});
  const [, start] = useTransition();
  const [picked, setPicked] = useState(() => new Set(answer?.roles));
  const [why, setWhy] = useState(answer?.why ?? "");
  const [changed, setChanged] = useState(false);
  const left = WHY_MAX - why.trim().length;

  return (
    <>
      <form
        action={action}
        onSubmit={(e) => {
          setChanged(false);
          submitKeepingFields(e, action, start);
        }}
        className="space-y-6"
      >
        <fieldset>
          <legend className={label}>What are you interested in? Pick any.</legend>
          <div className="space-y-2">
            {roles.map((r) => (
              <label
                key={r.id}
                className={`flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border px-4 py-3 transition-colors duration-150 has-focus-visible:ring-2 has-focus-visible:ring-maize ${
                  picked.has(r.id) ? "border-maize/60 bg-maize/10" : "border-line hover:bg-white/[0.04]"
                }`}
              >
                <input
                  type="checkbox"
                  name="role"
                  value={r.id}
                  checked={picked.has(r.id)}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(r.id);
                    else next.delete(r.id);
                    setPicked(next);
                    setChanged(true);
                  }}
                  className="mt-0.5 size-5 shrink-0 accent-maize"
                />
                <span className="min-w-0 break-words">
                  <span className="block font-semibold text-fg">{r.name}</span>
                  {r.blurb && <span className="block text-sm text-fg-2">{r.blurb}</span>}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <label htmlFor="why" className={label}>
            Why? <span className="font-normal text-fg-3">(optional)</span>
          </label>
          <textarea
            id="why"
            name="why"
            rows={4}
            maxLength={WHY_MAX}
            value={why}
            onChange={(e) => {
              setWhy(e.target.value);
              setChanged(true);
            }}
            aria-describedby="why-help"
            className={`${field} resize-y`}
          />
          <p id="why-help" className="mt-1.5 text-sm text-fg-3">
            What you&apos;d like to do, or what you&apos;ve done before. {left} characters left.
          </p>
        </div>

        <p className="text-sm text-fg-2">Only officers see your answer. You can change or withdraw it here.</p>

        <div aria-live="polite" className="empty:hidden">
          {state.error && !changed && <Alert tone="error" title={state.error} />}
          {state.saved && !changed && !pending && answer && <Alert tone="success" title="Got it, thanks! Officers can see your answer." />}
        </div>

        <button type="submit" disabled={pending || !picked.size} className={button({ size: "lg", full: true })}>
          <Send aria-hidden="true" />
          {pending ? "Saving…" : answer ? "Save changes" : "Send"}
        </button>
      </form>
      {answer && (
        <div className="mt-3">
          <WithdrawButton
            onDone={() => {
              setPicked(new Set());
              setWhy("");
              setChanged(false);
            }}
          />
        </div>
      )}
    </>
  );
}

/** The answer someone gave before the form closed: to read or withdraw. */
export function ClosedAnswer({ roles, why }: { roles: string[]; why: string }) {
  return (
    <section aria-labelledby="your-answer" className={`${card} mt-6 p-5`}>
      <h2 id="your-answer" className="text-lg text-fg">
        Your answer
      </h2>
      <p className="mt-1 break-words text-fg">{roles.join(", ")}</p>
      {why && <p className="mt-2 break-words whitespace-pre-line text-fg-2">{why}</p>}
      <p className="mt-3 text-sm text-fg-2">Officers can still see it. You can&apos;t change it while the form is closed.</p>
      <div className="mt-3">
        <WithdrawButton />
      </div>
    </section>
  );
}

function WithdrawButton({ onDone }: { onDone?: () => void }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={button({ variant: "ghost", full: true })}>
        <Trash2 aria-hidden="true" />
        Withdraw my answer
      </button>
      <ConfirmDialog
        open={open}
        title="Withdraw your answer?"
        onCancel={() => setOpen(false)}
        error={error}
        actions={
          <>
            <button type="button" onClick={() => setOpen(false)} className={button({ variant: "secondary" })}>
              Keep it
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await attempt(withdrawInvolvedAnswer);
                  setError(r.error ?? null);
                  if (r.error) return;
                  setOpen(false);
                  onDone?.();
                })
              }
              className={button({ variant: "danger" })}
            >
              {pending ? "Withdrawing…" : "Withdraw"}
            </button>
          </>
        }
      >
        <p>It&apos;s deleted, and officers won&apos;t see it anymore.</p>
      </ConfirmDialog>
    </>
  );
}
