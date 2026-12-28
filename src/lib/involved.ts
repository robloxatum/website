// The "Get involved" form: what a member may send. No runtime imports: the unit
// tests run this file directly with Node. The database checks the same
// (supabase/migrations/20270113000000_get_involved.sql).

export const WHY_MAX = 500;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function readAnswer(roles: unknown[], why: unknown): { ok: { roles: string[]; why: string } } | { error: string } {
  const picked = [...new Set(roles.filter((r): r is string => typeof r === "string" && UUID.test(r)))];
  if (!picked.length) return { error: "Pick at least one." };
  const text = String(why ?? "").replace(/\r\n?/g, "\n").replace(/\t/g, " ").trim();
  if (/[\u0000-\u0009\u000b-\u001f\u007f]/.test(text)) return { error: "Plain text only, please." };
  if (text.length > WHY_MAX) return { error: `Keep it to ${WHY_MAX} characters (it's ${text.length}).` };
  return { ok: { roles: picked, why: text } };
}
