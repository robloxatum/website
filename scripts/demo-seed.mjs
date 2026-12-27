// Fake data for the local demo. Everyone is made up. It goes through the same
// database functions the site uses, as the fake officers and members, so the
// activity log and every rule behave as on the real site.
import { createClient } from "@supabase/supabase-js";
import { DEMO_ACCOUNTS, demoEmail } from "../src/app/demo/accounts.ts";
import { isLocalUrl } from "../src/lib/e2e.ts";

const CROWD = [
  "Ava Brooks", "Ben Carter", "Chloe Diaz", "Dev Patel", "Emi Sato", "Finn Murphy", "Grace Kim", "Hugo Marsh",
  "Isla Reed", "Jonah Wells", "Kira Novak", "Leo Grant", "Maya Singh", "Noah Price", "Opal Hayes", "Pia Lund",
  "Quinn Foster", "Rosa Vega", "Sam Okafor", "Tess Nolan", "Uma Shah", "Vic Romano", "Wren Ellis",
];
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export async function seedDemo({ apiUrl, publishableKey, serviceRoleKey, password }) {
  if (!isLocalUrl(apiUrl)) throw new Error(`Refusing to seed a database that isn't on this machine (${apiUrl}).`);
  const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(apiUrl, serviceRoleKey, noSession);
  const ok = async (query, what) => {
    const { data, error } = await query;
    if (error) throw new Error(`Demo data, ${what}: ${error.message}`);
    return data;
  };
  const at = (ms) => new Date(Date.now() + ms).toISOString();

  const person = async (email, name, extra = {}) => {
    const { user } = await ok(
      admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name } }),
      `account ${email}`,
    );
    await ok(admin.from("profiles").update({ full_name: name, onboarded_at: at(-60 * DAY), ...extra }).eq("id", user.id), `profile ${email}`);
    const client = createClient(apiUrl, publishableKey, noSession);
    await ok(client.auth.signInWithPassword({ email, password }), `sign-in ${email}`);
    const rpc = (fn, args) => ok(client.rpc(fn, args), `${fn} as ${name}`);
    return { id: user.id, rpc };
  };
  const EXTRA = { owner: { is_officer: true, is_owner: true }, officer: { is_officer: true } };
  const who = {};
  for (const key of Object.keys(DEMO_ACCOUNTS)) who[key] = await person(demoEmail(key), DEMO_ACCOUNTS[key].name, EXTRA[key]);
  const { owner, officer } = who;
  const crowd = [];
  for (let i = 0; i < CROWD.length; i += 6) {
    const some = CROWD.slice(i, i + 6);
    crowd.push(...(await Promise.all(some.map((name, j) => person(`demo-${String(i + j + 1).padStart(2, "0")}@umich.edu`, name)))));
  }
  const here = [who.member, who.committee, ...crowd];

  await owner.rpc("set_member_role", { p_user_id: who.director.id, p_role: "director" });
  await owner.rpc("set_member_role", { p_user_id: who.committee.id, p_role: "committee" });

  const event = async (row) => (await ok(admin.from("events").insert({ location: "BBB 1670", ...row }).select("id").single(), `event ${row.title}`)).id;
  const past = await event({ title: "Obby Race", category: "social", starts_at: at(-7 * DAY), ends_at: at(-7 * DAY + 2 * HOUR), description: "Fastest through the obby wins." });
  const live = await event({
    title: "Demo Game Night", category: "game_night", checkin_open: true, starts_at: at(-45 * MIN), ends_at: at(6 * HOUR),
    description: "A made-up event with check-ins, teams, polls and a raffle.",
  });
  const upcoming = await event({ title: "Studio Workshop", category: "workshop", capacity: 40, starts_at: at(5 * DAY), ends_at: at(5 * DAY + 2 * HOUR), description: "Build your first game in Roblox Studio." });

  const attended = (event_id, people, start) =>
    ok(admin.from("attendance").insert(people.map((p, i) => ({ event_id, user_id: p.id, checked_in_at: at(start + i * MIN) }))), "check-ins");
  await attended(past, [...here.slice(0, 14), who.deleted], -7 * DAY);
  await attended(live, here, -40 * MIN);
  await owner.rpc("owner_add_attendance", { p_event_id: past, p_user_id: here[16].id });
  await ok(admin.from("event_rsvps").insert(here.slice(0, 12).map((p) => ({ event_id: upcoming, user_id: p.id }))), "RSVPs");

  // Teams, then a few people who left.
  await officer.rpc("set_event_team_count", { p_event_id: live, p_count: 4 });
  await officer.rpc("shuffle_event_teams", { p_event_id: live });
  for (const p of here.slice(-3)) await officer.rpc("set_event_presence", { p_event_id: live, p_user_id: p.id, p_status: "left" });

  // A closed poll with results, an open one, and an open question with answers.
  const poll = async (question, options, votes) => {
    await officer.rpc("create_event_poll", { p_event_id: live, p_question: question, p_kind: "single", p_options: options, p_max_picks: null, p_correct: null });
    const { id } = await ok(admin.from("event_polls").select("id").eq("event_id", live).eq("question", question).single(), "poll");
    await officer.rpc("open_event_poll", { p_poll_id: id });
    const rows = await ok(admin.from("event_poll_options").select("id").eq("poll_id", id).order("position"), "poll options");
    // Not the member and committee accounts: the open poll is theirs to answer.
    for (const [i, pick] of votes.entries()) await crowd[i].rpc("vote_event_poll", { p_poll_id: id, p_option_ids: [rows[pick].id] });
    return id;
  };
  const closed = await poll("What should we play first?", ["Obby", "Tycoon", "Horror", "Party games"], [0, 0, 1, 3, 3, 3, 2, 3, 0, 1, 3, 2, 3, 1]);
  await officer.rpc("close_event_poll", { p_poll_id: closed });
  await poll("Pizza or tacos next time?", ["Pizza", "Tacos", "Both"], [0, 1, 2, 2, 0, 2, 1, 2]);
  await officer.rpc("ask_event_question", { p_event_id: live, p_text: "What game should we build next?" });
  const question = (await ok(admin.from("event_questions").select("id").eq("event_id", live).single(), "question")).id;
  const answers = ["A Michigan tycoon", "Campus parkour", "Escape the library", "Squirrel simulator", "A cooking race", "Bus route obby"];
  for (const [i, text] of answers.entries()) await crowd[i].rpc("answer_event_question", { p_question_id: question, p_text: text });

  // A wheel with one skip and one winner, both already shown on the projector.
  await officer.rpc("create_raffle_wheel", { p_event_id: live, p_name: "Robux gift card" });
  const wheel = (await ok(admin.from("raffle_wheels").select("id").eq("event_id", live).single(), "wheel")).id;
  const draws = () => ok(admin.from("raffle_draws").select("id").eq("wheel_id", wheel).eq("status", "won"), "raffle draws");
  await officer.rpc("draw_raffle_winner", { p_wheel_id: wheel });
  await officer.rpc("skip_raffle_draw", { p_draw_id: (await draws())[0].id });
  await officer.rpc("draw_raffle_winner", { p_wheel_id: wheel });

  await owner.rpc("owner_delete_account", { p_user_id: who.deleted.id });

  const e = `/officer/events/${live}`;
  return [
    { label: "Event remote", who: "officer", path: `${e}?tab=remote` },
    { label: "Present QR", who: "officer", path: `${e}/present` },
    { label: "Check-in", who: "officer", path: `${e}?tab=checkin` },
    { label: "Attendance", who: "officer", path: `${e}?tab=attendance` },
    { label: "Raffle wheel", who: "officer", path: `${e}/raffle/${wheel}` },
    { label: "Polls", who: "officer", path: `${e}?tab=polls` },
    { label: "Teams", who: "officer", path: `${e}?tab=teams` },
    { label: "Questions", who: "officer", path: `${e}?tab=questions` },
    { label: "Analytics", who: "officer", path: "/officer/analytics" },
    { label: "Members", who: "owner", path: "/officer/members" },
  ];
}
