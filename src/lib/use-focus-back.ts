"use client";

import { useEffect, useRef } from "react";

/**
 * For a button that is replaced by an inline form while `open`: when the form
 * closes (saved or cancelled), focus goes back to the button instead of being
 * lost to the top of the page. Put the ref on the button. If focus has already
 * moved somewhere else, it's left alone.
 */
export function useFocusBack<T extends HTMLElement = HTMLButtonElement>(open: boolean) {
  const ref = useRef<T>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open && (!document.activeElement || document.activeElement === document.body)) ref.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return ref;
}
