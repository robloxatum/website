import "server-only";
import { createHmac } from "node:crypto";
import { e2eEnabled } from "@/lib/e2e";
import { createAdminClient } from "@/lib/supabase/admin";
import { alertEmail, databaseDownEmail, type ErrorReport, withoutSecrets } from "./message";
import { networkOf } from "./read-report";
import { canEmailAlerts, emailErrorAlert } from "./send-email";

// Error alerts: every crash on the live site is noted in the database, which
// decides whether it gets an email (supabase/migrations/20270110000000_error_alerts.sql).

/** The live site only (not previews or localhost), and only once it's set up. */
export const alertsOn = () => (process.env.VERCEL_ENV === "production" || e2eEnabled()) && canEmailAlerts();

/** End-to-end test builds only: a local stand-in gets the emails. */
const service = () => (e2eEnabled() ? process.env["E2E_EMAIL_SERVICE"] : undefined);

type Answer = { send_email: boolean; message: string; page: string; is_new: boolean; times_since_email: number; last_today: boolean };

async function emailIfDue(source: ErrorReport["source"], answer: Answer, code?: string) {
  if (!answer.send_email) return;
  const email = alertEmail(
    { source, message: answer.message, page: answer.page, isNew: answer.is_new, timesSinceEmail: answer.times_since_email, lastToday: answer.last_today, code },
    new Date(),
  );
  await emailErrorAlert(email, { service: service() });
}

/** A crash on the server. Never throws. */
export async function alertServerError(message: string, page: string, code?: string) {
  try {
    if (!alertsOn()) return;
    const db = createAdminClient();
    const { data, error } = db
      ? await db.rpc("record_site_error", { p_source: "server", p_message: withoutSecrets(message), p_page: page }).abortSignal(AbortSignal.timeout(5000)).single<Answer>()
      : { data: null, error: { message: "SUPABASE_SECRET_KEY isn't set" } };
    if (data) return await emailIfDue("server", data, code);
    console.error("Couldn't note an error", error?.message);
    // One an hour, however many servers ask.
    await emailErrorAlert(databaseDownEmail(), { service: service(), once: `database-${new Date().toISOString().slice(0, 13)}` });
  } catch (e) {
    console.error("Error alert failed", e instanceof Error ? e.message : e);
  }
}

/** The sender's address, as a code that can't be turned back and changes every day. */
function senderHash(ip: string, key: string) {
  return createHmac("sha256", key).update(`browser-report ${new Date().toISOString().slice(0, 10)} ${networkOf(ip)}`).digest("hex");
}

/** A crash in a visitor's browser. False: too many reports, this one was dropped. */
export async function alertBrowserError(ip: string, message: string, page: string): Promise<boolean> {
  const key = process.env.SUPABASE_SECRET_KEY;
  const db = createAdminClient();
  if (!key || !db) {
    // Never hash an address without a key: anyone could work it back out.
    console.error("Browser error not noted: SUPABASE_SECRET_KEY isn't set");
    return true;
  }
  const { data, error } = await db
    .rpc("record_browser_error", { p_sender: senderHash(ip, key), p_message: withoutSecrets(message), p_page: page })
    .abortSignal(AbortSignal.timeout(5000))
    .maybeSingle<Answer>();
  if (error) {
    console.error("Couldn't note a browser error", error.message);
    return true;
  }
  if (!data) return false;
  await emailIfDue("browser", data);
  return true;
}

/** Daily: deletes old errors. Never throws. */
export async function clearOldErrors() {
  try {
    const { error } = (await createAdminClient()?.rpc("clear_old_site_errors")) ?? {};
    if (error) console.error("Couldn't clear old errors", error.message);
  } catch (e) {
    console.error("Couldn't clear old errors", e instanceof Error ? e.message : e);
  }
}
