import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";
import { NO_ANSWER_MS, watchAnswer } from "./no-answer";

/** For things that must not happen twice: the reply can get lost after the server did it. */
export const CHECK_FIRST = "Connection lost. Check whether it went through before trying again.";

/** What to tell someone when a call to the server fails before an answer comes back. */
export function connectionMessage(e: unknown, lost = "No connection. Try again."): string {
  if (unstable_isUnrecognizedActionError(e)) return "The site was just updated. Reload the page and try again.";
  // fetch() rejects with a TypeError when the network drops, in every browser.
  if (e instanceof TypeError || (typeof navigator !== "undefined" && !navigator.onLine)) return lost;
  return "Something went wrong. Reload the page and try again.";
}

/**
 * Runs a server action and turns a dropped connection into its usual
 * `{ error }`, so the button says so in place. Without this the whole page is
 * replaced by the error screen, with everything typed or picked on it.
 * Redirects and not-found still go through. No answer at all for 15 seconds:
 * NoAnswerNotice says so.
 */
export async function attempt<T extends { error?: string }>(action: () => Promise<T>, lost?: string): Promise<T> {
  try {
    return await watchAnswer(action());
  } catch (e) {
    unstable_rethrow(e);
    return { error: connectionMessage(e, lost) } as T;
  }
}

/** The same for a form's action (useActionState): what was there stays, with the error added. `ms`: longer, if files are sent too. */
export function attemptForm<S extends { error?: string }>(action: (prev: S, formData: FormData) => Promise<S>, lost?: string, ms = NO_ANSWER_MS) {
  return async (prev: S, formData: FormData): Promise<S> => {
    try {
      return await watchAnswer(action(prev, formData), ms);
    } catch (e) {
      unstable_rethrow(e);
      // "Saved!" from the last time isn't true of this one.
      return { ...prev, saved: undefined, published: undefined, cleared: undefined, notice: undefined, error: connectionMessage(e, lost) };
    }
  };
}
