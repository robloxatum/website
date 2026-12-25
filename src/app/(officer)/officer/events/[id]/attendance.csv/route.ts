import { getProfile } from "@/lib/auth";
import { csvResponse, toCsv } from "@/lib/csv";
import { isUuid } from "@/lib/events";
import { exportDate, exportDateTime } from "@/lib/time";
import { type AttendeeRow, exportNotLogged, getAttendees, getOfficerEvent, getRsvps, logExport } from "../../../data";

export async function GET(_request: Request, ctx: RouteContext<"/officer/events/[id]/attendance.csv">) {
  const { id } = await ctx.params;
  const profile = await getProfile();
  if (!profile?.is_officer) return new Response("Officers only", { status: 403 });
  if (!isUuid(id)) return new Response("Not found", { status: 404 });

  const data = await getOfficerEvent(id);
  if (!data) return new Response("Not found", { status: 404 });
  const [attendees, rsvps] = await Promise.all([getAttendees(id), getRsvps(id)]);
  const rsvped = new Set(rsvps.map((r) => r.user_id));
  const checkedIn = new Set(attendees.map((a) => a.user_id));
  const person = (p: AttendeeRow["profiles"]) => [
    p?.full_name,
    p?.nickname,
    p?.uniqname,
    p ? `${p.uniqname}@umich.edu` : "",
    p?.roblox_username,
  ];

  // Everyone who checked in, then people who RSVP'd but didn't check in.
  const csv = toCsv([
    ["Name", "Nickname", "Uniqname", "Email", "Roblox username", "Checked in", "Checked in at (Ann Arbor time)", "Manual", "RSVP"],
    ...attendees.map((a) => [
      ...person(a.profiles),
      "Yes",
      exportDateTime(a.checked_in_at), // for a manual entry, when it was added
      a.is_manual ? "Yes" : "No",
      rsvped.has(a.user_id) ? "Yes" : "No",
    ]),
    ...rsvps.filter((r) => !checkedIn.has(r.user_id)).map((r) => [...person(r.profiles), "No", "", "", "Yes"]),
  ]);
  const date = exportDate(data.event.starts_at);
  if (!(await logExport("attendance", id))) return exportNotLogged();
  return csvResponse(csv, `attendance-${date}-${data.event.title}.csv`);
}
