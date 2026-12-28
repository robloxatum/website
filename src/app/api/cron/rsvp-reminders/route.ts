import { sendRsvpReminders } from "@/lib/push/send";
import { reminderCode } from "@/lib/push/subscription";

/**
 * Reminders for people who RSVP'd (the day before, an hour before). The database
 * calls this when one is due, with a code that works once
 * (private.call_for_rsvp_reminders). Without a code it accepts, nothing happens.
 * A failure isn't caught here, so the club gets an error alert.
 */
export async function POST(request: Request) {
  const noStore = { "Cache-Control": "no-store" };
  const code = reminderCode(request.headers.get("authorization"));
  const result = code && (await sendRsvpReminders(code));
  if (!result) return Response.json({ ok: false }, { status: 401, headers: noStore });
  return Response.json({ ok: true, ...result }, { headers: noStore });
}
