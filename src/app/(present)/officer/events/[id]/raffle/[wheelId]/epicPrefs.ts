"use client";

import { useCallback, useSyncExternalStore } from "react";

// On/off choices remembered on this device (the raffle's Epic mode and its
// sound). Both are off by default. Kept in memory too, so the switches still
// work where storage is blocked.
const CHANGE = "raffle-pref-change";
const memory = new Map<string, boolean>();

function read(key: string) {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return memory.get(key) ?? false;
  }
}

function write(key: string, on: boolean) {
  memory.set(key, on);
  try {
    if (on) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch {}
  window.dispatchEvent(new Event(CHANGE));
}

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE, onChange);
  };
}

export const EPIC_KEY = "raffle:epic";
export const SOUND_KEY = "raffle:sound";

/** [on, set] for a device-remembered switch. Off until hydrated. */
export function useDevicePref(key: string): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => false,
  );
  const set = useCallback((v: boolean) => write(key, v), [key]);
  return [on, set];
}
