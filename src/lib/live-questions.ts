// Live questions at events: limits, tidying and types shared by the officer
// screens and the member popup. The database enforces every rule
// (supabase/migrations/20261215000000_live_questions.sql); these give friendly
// errors first. No runtime imports: the unit tests run this file with Node.
//
// Answers are anonymous on the site, to officers too: nothing here (or
// anywhere in the site) ever has who sent an answer.

/** Keep in step with event_questions_text_check. */
export const QUESTION_MAX = 140;
/** Keep in step with question_answers_text_check. */
export const ANSWER_MAX = 50;

/** An open question for the signed-in member (public.my_open_questions()). */
export type OpenQuestion = { question_id: string; event_id: string; event_title: string; text: string; answered: boolean };

/**
 * An answer as officers see it (public.list_question_answers()), newest first:
 * never the sender, and no time (an exact time could point to who sent it).
 */
export type Answer = { id: string; text: string; shown: boolean; hidden: boolean };

/** Trims and collapses spaces (the database does the same). */
export function cleanText(raw: unknown): string {
  return String(raw ?? "").trim().replace(/\s+/g, " ");
}

/**
 * Characters as the text box counts them (maxLength counts UTF-16 units, so an
 * emoji is 2). Never more than the database counts, so anything the box allows
 * the database takes too.
 */
export function charCount(text: string): number {
  return text.length;
}

function lengthError(text: string, max: number, what: string): string | null {
  if (!text) return `Write ${what} first.`;
  if (charCount(text) > max) return `Keep it to ${max} characters.`;
  if (/[\u0000-\u001f\u007f]/.test(text)) return "That has a character we can't save.";
  return null;
}

export const questionError = (text: string) => lengthError(text, QUESTION_MAX, "a question");
export const answerError = (text: string) => lengthError(text, ANSWER_MAX, "an answer");

/** "12 / 50"-style counter text and whether it's over. */
export function counter(raw: string, max: number) {
  const n = charCount(raw);
  return { n, left: max - n, over: n > max, label: `${n} / ${max}` };
}

type AnswerRow = { id: string; text: string; shown: boolean; hidden: boolean };

/**
 * For the projector, from list_question_answers(): the answers an officer
 * tapped Show, and their text for the word cloud. Only Shown answers ever
 * reach the screen: an answer nobody has looked at yet (not shown, not
 * hidden) stays off it, in the cloud too.
 */
export function projectorAnswers(data: unknown): { answers: { id: string; text: string }[]; cloud: string[] } {
  const rows = Array.isArray(data) ? (data as AnswerRow[]) : [];
  const shown = rows.filter((a) => a.shown && !a.hidden);
  return {
    answers: shown.map(({ id, text }) => ({ id, text })),
    cloud: shown.map((a) => a.text),
  };
}
