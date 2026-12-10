"use client";

import { useEffect, useSyncExternalStore } from "react";

// Show/hide the "N checked in" count on projector views, remembered on this
// device and shared by every view that shows it (the Present page, the live
// presenter). Kept in memory too, so the toggle still works where storage is
// blocked.
const HIDE_COUNT_KEY = "present:hide-count";
const HIDE_COUNT_EVENT = "present-hide-count";
let hideCountFallback = false;

export function readHideCount() {
  try {
    return localStorage.getItem(HIDE_COUNT_KEY) === "1";
  } catch {
    return hideCountFallback;
  }
}

export function writeHideCount(hidden: boolean) {
  hideCountFallback = hidden;
  try {
    if (hidden) localStorage.setItem(HIDE_COUNT_KEY, "1");
    else localStorage.removeItem(HIDE_COUNT_KEY);
  } catch {}
  window.dispatchEvent(new Event(HIDE_COUNT_EVENT));
}

function subscribeHideCount(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(HIDE_COUNT_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(HIDE_COUNT_EVENT, onChange);
  };
}

/** Whether the count is hidden. Server/hydration snapshot: hidden, so a hidden count never flashes on screen. */
export function useHideCount() {
  return useSyncExternalStore(subscribeHideCount, readHideCount, () => true);
}

/**
 * A one-key shortcut (e.g. "h", "r") for a projector view. Ignored while
 * typing (inputs, text areas, selects, editable text), with a modifier held,
 * or on key repeat.
 */
export function useKeyShortcut(key: string, onPress: () => void) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key.toLowerCase() !== key || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || t.closest("input, textarea, select"))) return;
      e.preventDefault();
      onPress();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [key, onPress]);
}
