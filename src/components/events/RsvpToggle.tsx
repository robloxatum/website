"use client";

import { CircleCheck, Hand, LogIn, RotateCcw } from "lucide-react";
import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import Link from "next/link";
import { useEffect, useEffectEvent, useState } from "react";
import { rsvpForm } from "@/app/(main)/events/rsvp-action";
import { RsvpLine } from "@/components/events/RsvpLine";
import { button, overPicture } from "@/components/ui/styles";
import type { CalendarEvent } from "@/lib/calendar";
import { RSVP_PARAM } from "@/lib/rsvp";
import { loadClient } from "@/lib/supabase/client-lazy";
import { useHydrated } from "@/lib/use-hydrated";

/** On the way back from signing in to RSVP: /events/<id>?rsvp=1. */

type State =
  | { kind: "loading" }
  | { kind: "signed-out" }
  // Couldn't find out whether they're going: never guess "I'm going".
  | { kind: "failed" }
  | { kind: "ready"; userId: string; going: boolean; justJoined: boolean };

/**
 * "I'm going" toggle for an upcoming or live event: the yellow (primary) action
 * on the event page until event day (`primary`), then outline. Once RSVP'd it
 * reads "You're going" with a check. Private: only the member's
 * own RSVP is read or written (RLS), and no counts or names are shown. Signed
 * out, it sends people to sign in and back to this event, where the RSVP is
 * saved for them. RSVP never affects
 * check-in. Callers hide it once the event is over.
 */
export function RsvpToggle({
  event,
  primary = true,
  onPicture = false,
  className = "",
}: {
  event: CalendarEvent;
  primary?: boolean;
  /** Over a picture: its outline buttons get a solid background. */
  onPicture?: boolean;
  className?: string;
}) {
  const behind = onPicture ? overPicture : "";
  const [state, setState] = useState<State>({ kind: "loading" });
  const hydrated = useHydrated();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Goes up on each "Try again".
  const [tries, setTries] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const supabase = await loadClient();
      const { data: auth, error: authError } = await supabase.auth.getClaims();
      const userId = auth?.claims?.sub;
      if (cancelled) return;
      if (!userId) return setState({ kind: authError && isAuthRetryableFetchError(authError) ? "failed" : "signed-out" });
      const { data, error: readError } = await supabase
        .from("event_rsvps")
        .select("event_id")
        .eq("event_id", event.id)
        .eq("user_id", userId)
        .maybeSingle();
      if (cancelled) return;
      setState(readError ? { kind: "failed" } : { kind: "ready", userId, going: !!data, justJoined: false });
    })().catch(() => !cancelled && setState({ kind: "failed" }));
    // No answer after a while (a bad connection can hang): offer to try again.
    const slow = setTimeout(() => !cancelled && setState((s) => (s.kind === "loading" ? { kind: "failed" } : s)), 12_000);
    return () => {
      cancelled = true;
      clearTimeout(slow);
    };
  }, [event.id, tries]);

  // Back from "RSVP with umich": finish the RSVP they asked for (once; the
  // address then loses its ?rsvp=1, so a reload or a shared link does nothing).
  const askedFor = useEffectEvent(() => {
    if (state.kind !== "ready") return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has(RSVP_PARAM) || url.pathname !== `/events/${event.id}`) return;
    url.searchParams.delete(RSVP_PARAM);
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    if (!state.going) void toggle();
  });
  useEffect(() => {
    if (state.kind === "ready") askedFor();
  }, [state.kind]);

  async function toggle() {
    if (state.kind !== "ready" || busy) return;
    setBusy(true);
    setError(null);
    let err: { code?: string; message?: string } | null;
    try {
      const supabase = await loadClient();
      const signal = AbortSignal.timeout(12_000); // never stuck on a hung connection
      ({ error: err } = state.going
        ? await supabase.from("event_rsvps").delete().eq("event_id", event.id).eq("user_id", state.userId).abortSignal(signal)
        : await supabase.from("event_rsvps").upsert({ event_id: event.id }, { onConflict: "event_id,user_id", ignoreDuplicates: true }).abortSignal(signal));
      // No answer (no code): it may have been saved anyway, so ask what's true now.
      if (err && !err.code) {
        const { data, error: readError } = await supabase
          .from("event_rsvps")
          .select("event_id")
          .eq("event_id", event.id)
          .eq("user_id", state.userId)
          .abortSignal(AbortSignal.timeout(12_000))
          .maybeSingle();
        if (!readError && !!data !== state.going) err = null;
      }
    } catch {
      err = {};
    } finally {
      setBusy(false);
    }
    if (err) {
      setError(
        err.code === "42501"
          ? "RSVP is closed for this event."
          : err.message === "rate_limited" // 20 changes per 10 minutes (private.limit_rsvp_changes)
            ? "Too many changes. Try again in a few minutes."
            : err.code
              ? "Couldn't save your RSVP. Please try again."
              : "No connection. Try again.",
      );
      return;
    }
    setState({ ...state, going: !state.going, justJoined: !state.going });
  }

  if (state.kind === "signed-out") {
    return (
      <div className={className}>
        <Link
          href={`/login?next=${encodeURIComponent(`/events/${event.id}?${RSVP_PARAM}=1`)}`}
          className={button({ variant: primary ? "primary" : "secondary", size: "lg", className: "w-full sm:w-auto" })}
        >
          <LogIn aria-hidden="true" />
          RSVP with umich
        </Link>
        <p className="mt-2 text-center text-sm text-fg-2 sm:text-left">First time? This creates your account.</p>
      </div>
    );
  }

  if (state.kind === "failed") {
    return (
      <div className={`space-y-3 ${className}`}>
        <button
          type="button"
          onClick={() => {
            setState({ kind: "loading" });
            setTries((n) => n + 1);
          }}
          className={button({ variant: "secondary", size: "lg", className: `w-full sm:w-auto ${behind}` })}
        >
          <RotateCcw aria-hidden="true" />
          Try again
        </button>
        <p role="alert" className="text-sm font-semibold text-bad">
          Couldn&apos;t load your RSVP. Check your connection.
        </p>
      </div>
    );
  }

  const going = state.kind === "ready" && state.going;
  return (
    // While it loads signed out: the height with "First time?" under the button, so nothing below moves.
    <form
      action={rsvpForm} // before the scripts start
      onSubmit={(e) => {
        e.preventDefault();
        void toggle();
      }}
      className={`space-y-3 ${state.kind === "loading" ? "min-h-20 signed-in:min-h-0" : ""} ${className}`}
    >
      <input type="hidden" name="event" value={event.id} />
      <button
        type="submit"
        aria-pressed={going}
        disabled={hydrated && (state.kind === "loading" || busy)}
        className={button({
          // RSVP'd: an outline button with a green check, so it reads as done rather than as a call to action.
          variant: primary && !going ? "primary" : "secondary",
          size: "lg",
          // Full width on phones, like the other event-page buttons.
          className: `w-full sm:w-auto ${going ? "border-ok/60!" : ""} ${primary && !going ? "" : behind} ${state.kind === "loading" ? "opacity-60" : ""}`,
        })}
      >
        {going ? <CircleCheck aria-hidden="true" className="text-ok" /> : <Hand aria-hidden="true" />}
        {going ? <>You&rsquo;re going</> : <>I&rsquo;m going</>}
      </button>
      <div aria-live="polite">{error && <p className="text-sm font-semibold text-bad">{error}</p>}
      </div>
      <RsvpLine>
        {state.kind === "ready" && state.going && (
          <p className="text-sm text-fg-2">
            {state.justJoined ? "You're on the list. " : "You said you're going. "}
            Only officers can see RSVPs. Tap &ldquo;You&rsquo;re going&rdquo; to undo.
          </p>
        )}
      </RsvpLine>
    </form>
  );
}
