// Festival mode: a session at a table, as public.tabling_sessions() returns it.
// No runtime imports: the unit tests run this file directly with Node.

export type TablingSession = {
  id: string;
  label: string;
  started_at: string;
  /** Null while it runs. */
  ended_at: string | null;
  /** Null once it's over with 1 or 2 sign-ups (`few`): those could be matched to a person. */
  joined: number | null;
  few: boolean;
};

/** "12 sign-ups", "1 sign-up", "Fewer than 3 sign-ups". */
export function signUps(s: Pick<TablingSession, "joined" | "few">): string {
  if (s.few || s.joined === null) return "Fewer than 3 sign-ups";
  return `${s.joined} ${s.joined === 1 ? "sign-up" : "sign-ups"}`;
}

/** The public big screen with this label's QR code: <base>/table?src=<label>. */
export const tableUrl = (base: string, label: string) => `${base.replace(/\/$/, "")}/table?src=${label}`;
