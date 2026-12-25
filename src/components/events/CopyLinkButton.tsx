"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { button } from "@/components/ui/styles";
import { copyText } from "@/lib/copy-text";
import { hostLine } from "@/lib/game-links";

/**
 * "Copy link" beside a private server's Join link. Roblox's in-app browser on
 * iPhones says "no permission" for these links; pasted into Notes and tapped
 * there, they open in the Roblox app. `name` says which link, for screen readers.
 */
export function CopyLinkButton({ url, name, className = "" }: { url: string; name: string; className?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function onClick() {
    const ok = await copyText(url);
    setState(ok ? "copied" : "failed");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), ok ? 2000 : 5000);
  }

  return (
    <button type="button" onClick={onClick} className={button({ variant: "secondary", className: `relative shrink-0 px-3.5! ${className}` })}>
      {state === "copied" ? <Check aria-hidden="true" className="text-ok" /> : <Copy aria-hidden="true" />}
      <span className={state === "idle" ? "" : "sr-only"}>
        Copy link<span className="sr-only"> for {name}</span>
      </span>
      <span role="status" className={state === "idle" ? "sr-only" : ""}>{state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy" : ""}</span>
    </button>
  );
}

/** Roblox can put a group in different servers: whose server to look for, and what to do. */
export function RejoinHint({ host }: { host: string | null }) {
  return (
    <p className="text-center text-sm text-fg-2">
      {host && <strong className="font-semibold text-fg">{hostLine(host)} </strong>}
      Don&apos;t see your group? Leave and rejoin with Copy link.
    </p>
  );
}

export function PhoneLinkHint() {
  return <p className="text-center text-sm text-fg-2">On a phone? Copy the link, paste it into Notes, and tap it there.</p>;
}
