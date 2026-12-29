"use client";

import { type RefObject, useEffect, useSyncExternalStore } from "react";

const never = () => () => {};

/** False until the page's scripts have started. Until then a form has to work as plain HTML. */
export const useHydrated = () => useSyncExternalStore(never, () => true, () => false);

/**
 * What someone typed before the page's scripts started is in the boxes, but
 * React doesn't know: its buttons stay grey. This tells it, once.
 */
export function useEarlyTyping(form: RefObject<HTMLFormElement | null>) {
  useEffect(() => {
    for (const el of form.current?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input:not([type=radio],[type=checkbox],[type=hidden]), textarea") ?? []) {
      // `defaultValue` is what the server sent.
      if (el.value === el.defaultValue) continue;
      // React skips an "input" whose value it thinks it has already seen.
      (el as { _valueTracker?: { setValue: (v: string) => void } })._valueTracker?.setValue(el.defaultValue);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }, [form]);
}
