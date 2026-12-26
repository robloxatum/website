"use client";

import { createContext, type ReactNode, useContext, useState } from "react";
import { createPortal } from "react-dom";

const Place = createContext<{ el: HTMLElement | null; setEl: (el: HTMLElement | null) => void } | null>(null);

/**
 * On a page with things under the RSVP button: goes around both, so the line
 * about the RSVP ("You said you're going…") can show in RsvpLinePlace, below
 * them. It's only known a moment after the page shows, and would push them down.
 */
export function RsvpLineArea({ children }: { children: ReactNode }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  return <Place value={{ el, setEl }}>{children}</Place>;
}

/** Where the line shows. */
export function RsvpLinePlace({ className = "" }: { className?: string }) {
  return <div ref={useContext(Place)?.setEl} aria-live="polite" className={className} />;
}

/** Is the line shown away from the button? Then it names the button. */
export const useRsvpLineElsewhere = () => useContext(Place) !== null;

/** The line itself, from RsvpToggle: in RsvpLinePlace if the page has one, else right here, under the button. */
export function RsvpLine({ children }: { children: ReactNode }) {
  const place = useContext(Place);
  if (!place) return children;
  return place.el && createPortal(children, place.el);
}
