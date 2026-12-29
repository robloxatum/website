"use client";

import { QrCode, RotateCcw, ScanLine, WifiOff } from "lucide-react";
import { unstable_rethrow, useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import { CodeInput } from "@/components/checkin/CodeInput";
import { ResultScreen, screenFor } from "@/components/checkin/ResultScreen";
import { button, card } from "@/components/ui/styles";
import { connectionMessage } from "@/lib/attempt";
import { CODE_PATTERN } from "@/lib/checkin-state";
import { watchAnswer } from "@/lib/no-answer";
import { CHECKED_IN_EVENT } from "@/lib/teams";
import type { CheckinResult, CheckinStatus } from "@/lib/types";
import { useEarlyTyping, useHydrated } from "@/lib/use-hydrated";
import { checkIn, checkInForm } from "./actions";

/** `refused`: why the plain form (checkInForm) came back here. */
export function CheckinClient({ initialCode, firstName, refused }: { initialCode: string; firstName: string; refused?: CheckinStatus }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const form = useRef<HTMLFormElement>(null);
  const [code, setCode] = useState(initialCode);
  const [result, setResult] = useState<CheckinResult | null>(null);
  // The check-in never got an answer: say so here, with the code still in the box.
  const [problem, setProblem] = useState<string | null>(() => (refused ? plainProblem(refused, firstName) : null));
  const [pending, startTransition] = useTransition();
  // The code we already auto-submitted from the URL, so it isn't sent twice.
  const autoSubmitted = useRef<string | null>(refused ? initialCode : null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Next keeps visited pages mounted but hidden (React Activity). Reset when
  // this page is hidden, so coming back to /checkin starts fresh instead of
  // showing an old result such as "Already checked in".
  useLayoutEffect(() => {
    return () => {
      setResult(null);
      setProblem(null);
      setCode("");
      // Don't clear autoSubmitted here: React Strict Mode runs this cleanup
      // right after mount in dev, which would submit the QR code twice. It is
      // cleared when ?code= leaves the URL (see the effect below).
    };
  }, []);

  function submit(value: string) {
    setProblem(null);
    startTransition(async () => {
      let res: CheckinResult;
      try {
        res = await watchAnswer(checkIn(value));
      } catch (e) {
        unstable_rethrow(e);
        return setProblem(connectionMessage(e));
      }
      if (res.status === "error") return setProblem("Something went wrong. Try again.");
      if (res.status === "not_signed_in") {
        router.push(`/login?next=${encodeURIComponent(`/checkin?code=${value}`)}`);
        return;
      }
      setResult(res);
      // The team card (if teams are set up, a check-in can be auto-assigned) looks again.
      if (res.status === "ok" || res.status === "already_checked_in") window.dispatchEvent(new Event(CHECKED_IN_EVENT));
      // Drop ?code= so a refresh doesn't resubmit it.
      if (window.location.search) router.replace("/checkin", { scroll: false });
    });
  }

  // Opened from a QR code: check in right away (once per scan).
  useEffect(() => {
    if (!CODE_PATTERN.test(initialCode)) {
      autoSubmitted.current = null; // URL was cleaned up; allow the next scan
      return;
    }
    if (autoSubmitted.current === initialCode) return;
    autoSubmitted.current = initialCode;
    submit(initialCode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCode]);

  // A code typed before the scripts started goes in now, like any other.
  useEarlyTyping(form);

  function onChange(raw: string) {
    const next = raw.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 5);
    setCode(next);
    setProblem(null);
    if (CODE_PATTERN.test(next) && !pending) submit(next);
  }

  if (result) {
    return (
      <ResultScreen
        result={result}
        firstName={firstName}
        code={code}
        onAgain={() => {
          setResult(null);
          submit(code);
        }}
        onRetry={() => {
          setResult(null);
          setCode("");
          setTimeout(() => inputRef.current?.focus(), 0);
        }}
      />
    );
  }

  const hasBadLetter = /[IO]/.test(code);
  const autoChecking = pending && CODE_PATTERN.test(initialCode) && code === initialCode;

  return (
    <div className="mx-auto max-w-md">
      <p className="text-sm font-semibold text-maize">Hey {firstName}!</p>
      <h1 className="mt-1 text-4xl text-fg">Event Check-In</h1>
      <p className="mt-2 text-fg-2">Scan the QR code in the room, or type the code from the screen.</p>

      <form
        ref={form}
        action={checkInForm}
        className={`mt-6 ${card} space-y-5 p-5 sm:p-6`}
        onSubmit={(e) => {
          e.preventDefault();
          if (CODE_PATTERN.test(code)) submit(code);
        }}
      >
        <label htmlFor="code" className="flex items-center justify-center gap-2 text-sm font-semibold text-fg">
          <ScanLine aria-hidden="true" className="size-4 text-maize" />
          Enter the 5-letter code
        </label>
        <CodeInput
          ref={inputRef}
          value={code}
          onChange={onChange}
          disabled={pending}
          autoFocus={!initialCode}
          invalid={hasBadLetter}
          describedBy="code-help"
        />
        <p id="code-help" aria-live="polite" className={`text-center text-sm ${hasBadLetter ? "font-semibold text-bad" : "text-fg-2"}`}>
          {hasBadLetter
            ? "Codes never use the letters I or O. Check the screen again."
            : "It's on the screen at the front of the room."}
        </p>
        {problem && (
          <p role="alert" className="flex items-center justify-center gap-2 text-center font-semibold text-bad">
            <WifiOff aria-hidden="true" className="size-5 shrink-0" />
            {problem}
          </p>
        )}
        <button type="submit" disabled={hydrated && (pending || !CODE_PATTERN.test(code))} className={button({ size: "lg", full: true })}>
          {problem ? <RotateCcw aria-hidden="true" /> : <QrCode aria-hidden="true" />}
          {pending ? (autoChecking ? "Checking you in…" : "Checking…") : problem ? "Try again" : "Check In"}
        </button>
      </form>
    </div>
  );
}

function plainProblem(status: CheckinStatus, firstName: string): string {
  if (status === "error") return "It didn't go through. Tap Try again.";
  const s = screenFor({ status, event_title: null }, firstName);
  return `${s.title}. ${s.body}`;
}
