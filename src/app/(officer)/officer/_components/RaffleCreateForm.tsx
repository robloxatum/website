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

/** Name a prize, make its wheel. `wheelIds`: the event's wheels so far. */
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
    <form key={state.created ?? 0} action={action} onSubmit={(e) => submitKeepingFields(e, action, startSubmit)} className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
      <div className="min-w-0 flex-1">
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
      <button type="submit" disabled={pending} className={button()}>
        <Plus aria-hidden="true" />
        {pending ? "Creating…" : "Create wheel"}
      </button>
      {state.error && (
        <p id={`${id}-error`} role="alert" className="text-sm font-semibold text-bad sm:basis-full">
          {state.error}
        </p>
      )}
    </form>
  );
}
