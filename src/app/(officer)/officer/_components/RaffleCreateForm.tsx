"use client";

import { Plus } from "lucide-react";
import { useActionState, useId, useTransition } from "react";
import { button, field, label } from "@/components/ui/styles";
import { attemptForm, CHECK_FIRST } from "@/lib/attempt";
import { submitKeepingFields } from "@/lib/form-submit";
import { WHEEL_NAME_MAX } from "@/lib/raffle";
import { createRaffleWheel, type RaffleFormState } from "../actions";

/** Name a prize, make its wheel. */
export function RaffleCreateForm({ eventId }: { eventId: string }) {
  const [state, action, pending] = useActionState<RaffleFormState, FormData>(attemptForm(createRaffleWheel.bind(null, eventId), CHECK_FIRST), {});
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
