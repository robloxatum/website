"use client";

import { useEffect } from "react";
import { sanitizeLabel } from "@/lib/flyer-links";
import { rememberJoinSource } from "@/lib/join-source";

/** Someone opened a link with a label (?src=<label>), on any page: keep the label in this tab, in case they sign up. */
export function RememberJoinSource() {
  useEffect(() => {
    rememberJoinSource(sanitizeLabel(new URLSearchParams(window.location.search).get("src") ?? ""));
  }, []);
  return null;
}
