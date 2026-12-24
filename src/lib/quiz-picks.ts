// What this tab's member picked in a live quiz, so the popup can say
// "Correct!" or "Not quite" once the answer is revealed: the database stores
// who voted and what was picked separately, and never matches them up. Quizzes
// only, in this tab only (sessionStorage), forgotten once they've seen the
// answer or signed out. No runtime imports: the unit tests run this file.

const KEY = "quiz-picks";
/** Older versions kept every poll's picks here, for good. */
const OLD_KEY = "live-poll-picks";
/** In place of the picks, once the answer was seen. */
const SEEN = "seen";

function read(): Record<string, unknown> {
  try {
    const all: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "{}");
    return all && typeof all === "object" && !Array.isArray(all) ? (all as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function write(pollId: string, value: string[] | typeof SEEN) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...read(), [pollId]: value }));
  } catch {
    // Private mode or storage full: no Correct!/Not quite, the answer is still shown.
  }
}

export const rememberQuizPicks = (pollId: string, optionIds: string[]) => write(pollId, optionIds);

export function quizPicks(pollId: string): string[] | null {
  const picks = read()[pollId];
  return Array.isArray(picks) ? picks.map(String) : null;
}

/** They've seen the answer: forget the picks, and don't show it again. */
export const quizAnswerSeen = (pollId: string) => write(pollId, SEEN);

export const wasQuizAnswerSeen = (pollId: string) => read()[pollId] === SEEN;

/** Deletes the picks older versions left behind. */
export function dropOldPicks() {
  try {
    localStorage.removeItem(OLD_KEY);
  } catch {
    // Storage is blocked: nothing was saved.
  }
}

/** Signing out: nothing is left for the next person. */
export function forgetQuizPicks() {
  dropOldPicks();
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Storage is blocked: nothing was saved.
  }
}
