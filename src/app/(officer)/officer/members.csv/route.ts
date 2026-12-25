import { getProfile } from "@/lib/auth";
import { csvResponse, toCsv } from "@/lib/csv";
import { titleName } from "@/lib/roles";
import { exportDate } from "@/lib/time";
import { exportNotLogged, logExport } from "../data";
import { getMembers } from "../members/data";

export async function GET() {
  const profile = await getProfile();
  if (!profile?.is_officer) return new Response("Officers only", { status: 403 });

  const members = await getMembers();
  const csv = toCsv([
    ["Name", "Nickname", "Uniqname", "Email", "Roblox username", "Officer", "Title", "Events attended", "Last check-in", "Joined"],
    ...members.map((m) => [
      m.full_name,
      m.nickname,
      m.uniqname,
      `${m.uniqname}@umich.edu`,
      m.roblox_username,
      m.is_officer ? "yes" : "no",
      titleName(m),
      m.total_attendance,
      m.last_checked_in_at ? exportDate(m.last_checked_in_at) : "",
      exportDate(m.created_at),
    ]),
  ]);
  if (!(await logExport("members"))) return exportNotLogged();
  return csvResponse(csv, `members-${exportDate(new Date().toISOString())}.csv`);
}
