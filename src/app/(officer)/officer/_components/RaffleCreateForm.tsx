"use client";

import { Plus } from "lucide-react";
import { useActionState, useId, useRef, useTransition } from "react";
import { button, field, label } from "@/components/ui/styles";
import { attemptForm, CHECK_FIRST } from "@/lib/attempt";
import { submitKeepingFields } from "@/lib/form-submit";
import { WHEEL_NAME_MAX } from "@/lib/raffle";
import { createRaffleWheel, type RaffleFormState } from "../actions";

const createCarefully = (eventId: string, prev: RaffleFormState, formData: FormData) =>
  attemptForm(createRaffleWheel.bind(null, eventId), CHECK_FIRST)(prev, formData);

const GROUPS = [
  { name: "committee", label: "Include committee members", hint: "" },
  { name: "directors", label: "Include directors", hint: "" },
  { name: "officers", label: "Include officers", hint: "not directors, and never the owner" },
];

/** Name a prize, choose who else is in, make its wheel. `wheelIds`: the event's wheels so far. */
export function RaffleCreateForm({ eventId, wheelIds }: { eventId: string; wheelIds: string[] }) {
  // The wheels there were at a try that got no answer, sent along with the next one (see createRaffleWheel).
  const unanswered = useRef<string | null>(null);
  const [state, action, pending] = useActionState<RaffleFormState, FormData>(async (prev, formData) => {
    if (unanswered.current !== null) formData.set("known", unanswered.current);
    else unanswered.current = wheelIds.join(",");
    const result = await createCarefully(eventId, prev, formData);
    if (result.error !== CHECK_FIRST) unanswered.current = null;
    return result;
  }, {});
  const [, startSubmit] = useTransition();
  const id = useId();
  return (
    // A new key after each wheel is made empties the box for the next one.
    <form key={state.created ?? 0} action={action} onSubmit={(e) => submitKeepingFields(e, action, startSubmit)} className="space-y-4">
      <div>
        <label htmlFor={id} className={label}>
          Wheel name
        </label>
        <input
          id={id}
          name="name"
          defaultValue={state.name}
          required
          maxLength={WHEEL_NAME_MAX}
          placeholder="Robux gift card"
          autoComplete="off"
          className={field}
          aria-describedby={state.error ? `${id}-error` : undefined}
        />
      </div>
      <fieldset aria-describedby={`${id}-groups`}>
        <legend className="text-sm font-semibold text-fg">Who else can win?</legend>
        <p id={`${id}-groups`} className="text-sm text-fg-2">
          Members always can. This can&apos;t be changed once the wheel is made.
        </p>
        <div className="mt-1 flex flex-col lg:flex-row lg:flex-wrap lg:gap-x-6">
          {GROUPS.map((g) => (
            <label key={g.name} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-fg">
              <input type="checkbox" role="switch" name={g.name} className="size-5 shrink-0 accent-maize" />
              <span>
                <span className="font-semibold">{g.label}</span>
                {g.hint && <span className="text-fg-3"> {g.hint}</span>}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <button type="submit" disabled={pending} className={button({ className: "max-sm:w-full" })}>
        <Plus aria-hidden="true" />
        {pending ? "Creating…" : "Create wheel"}
      </button>
      {state.error && (
        <p id={`${id}-error`} role="alert" className="text-sm font-semibold text-bad">
          {state.error}
        </p>
      )}
    </form>
  );
}
