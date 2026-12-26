"use client";

import { createContext, type ReactNode, useContext, useState } from "react";
import { createPortal } from "react-dom";

const Place = createContext<{ el: HTMLElement | null; setEl: (el: HTMLElement | null) => void } | null>(null);

/**
 * Goes around the RSVP button and what's under it, so the line about the RSVP
 * ("You said you're going…") can show in RsvpLinePlace, below them all. It's
 * only known a moment after the page shows, and would push them down.
 */
export function RsvpLineArea({ children }: { children: ReactNode }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  return <Place value={{ el, setEl }}>{children}</Place>;
}

/** Where the line shows. */
export function RsvpLinePlace({ className = "" }: { className?: string }) {
  return <div ref={useContext(Place)?.setEl} aria-live="polite" className={className} />;
}

/**
 * The line itself, from RsvpToggle: in RsvpLinePlace. A page without one (Home)
 * goes without it: the button says "You're going".
 */
export function RsvpLine({ children }: { children: ReactNode }) {
  const el = useContext(Place)?.el;
  return el ? createPortal(children, el) : null;
}
