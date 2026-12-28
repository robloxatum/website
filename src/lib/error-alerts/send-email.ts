// The only place the site sends email, and the only email it sends: error
// alerts, to ERROR_ALERT_EMAIL. The site never emails members (see CLAUDE.md).
// There is no way to pass another address in; tests/no-member-email.test.mjs
// fails if that changes, or if anything else starts sending email.
//
// Server only. No imports: the unit tests run this file directly with Node.

/** Resend's own sender: it only delivers to the Resend account's own address. */
const FROM = "Roblox at UM site <onboarding@resend.dev>";
const ONE_ADDRESS = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

const alertAddress = () => {
  const address = process.env.ERROR_ALERT_EMAIL?.trim() ?? "";
  return ONE_ADDRESS.test(address) ? address : null;
};

/** Whether both settings are there (RESEND_API_KEY, ERROR_ALERT_EMAIL). */
export const canEmailAlerts = () => Boolean(process.env.RESEND_API_KEY && alertAddress());

/**
 * Text only, never HTML. `once`: Resend sends one email per key a day, however
 * many servers ask.
 */
export async function emailErrorAlert({ subject, text }: { subject: string; text: string }, { service = "https://api.resend.com", once }: { service?: string; once?: string } = {}): Promise<boolean> {
  const to = alertAddress();
  if (!to || !process.env.RESEND_API_KEY) return false;
  try {
    const res = await fetch(`${service}/emails`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        ...(once ? { "Idempotency-Key": once } : {}),
      },
      body: JSON.stringify({ from: FROM, to: [to], subject, text }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) console.error("Error alert refused", res.status);
    return res.ok;
  } catch (e) {
    console.error("Error alert not sent", e instanceof Error ? e.message : e);
    return false;
  }
}
