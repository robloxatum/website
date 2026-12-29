# Roblox at UM website

Events and meeting check-in for Roblox at the University of Michigan.
Next.js 16 (App Router, Cache Components) + Supabase (Postgres, Google auth, Realtime), deployed on Vercel.

## What's where

| Path | What |
|---|---|
| `src/app/(site)/` | Public pages, sign-in, `/checkin`, `/profile`, officer pages |
| `src/app/(present)/officer/events/[id]/present` | Full-screen QR / code / live count |
| `src/app/(present)/officer/events/[id]/raffle/[wheelId]` | Full-screen raffle wheel (officers; wheels are made on the event's officer page) |
| `src/app/(present)/officer/events/[id]/answers` | Projector view of live-question answers an officer tapped Show (officers) |
| `src/app/(present)/officer/events/[id]/projector` | The event's projector window: follows what officers pick on their own screens (officers) |
| `src/app/(present)/table` | The big QR screen for a table on campus (nobody signed in); officers run sessions and see the count on `/officer/tabling` |
| `src/app/(present)/projector` | The same for a computer nobody is signed in on: shows a pairing code until an officer enters it |
| `src/app/auth/callback` | Google OAuth callback (re-checks umich.edu) |
| `src/lib/` | Supabase clients, auth helpers, time formatting, links config |
| `/officer/content` | Officers edit the community links, the FAQ on /links, “What we do” and the home Featured panel (stored in the database). Fixed links (email, calendar, mailing list) are in `src/lib/links.ts` |
| `supabase/migrations/` | Database schema, RLS policies and functions |
| `supabase/tests/` | Security tests |

## Security model

- **RLS on every table**, plus explicit grants, so access never depends on Supabase's default grants.
- **Event codes** live in `event_codes`, which only officers can read. While a check-in screen is on the projector and check-in is open, the code changes about every minute (`public.present_event_code`); each replaced one works for 3 more minutes (`private.past_event_codes`). "New code" stops every earlier code at once. An archived event's code answers like a wrong one.
- **Check-in** happens only through `public.check_in(code)`, a `security definer` function. It checks the code, that check-in is open (auto-closes at the end time unless an officer reopened it), and that the user hasn't checked in yet. It also rate-limits wrong codes (10 per 10 minutes). Members have no `INSERT` on `attendance`.
- **A bad connection**: checking in, RSVPs and votes work as plain forms when the page's scripts don't load (`/checkin/done`, `/rsvp`, `/vote`), and say whether it was saved. They never depend on live updates; a page that isn't getting those asks for itself every 10 seconds.
- **Live updates**: a checked-in phone listens on one channel per event, `event:<event id>` (`src/lib/event-channel.ts`), plus its own `wins:<user id>`. Messages are empty; their name says what to read again. After a drop, phones reconnect at random moments over about 6 seconds, to stay under the plan's 100 joins a second.
- **Officers**: `profiles.is_officer` can't be changed through the API. Only the owner can change roles (`public.set_member_role()`, from the Members page), and it refuses to change an owner or remove the last officer. Every permission check reads `is_officer` / `is_owner` only. `profiles.club_title` adds a title: a **director** is an officer with one, a **committee** member is a regular member with one. Titles are seen by the member and by officers; the public Team list on `/about` is separate, in `src/content/team.ts`.
- **umich.edu only**, enforced in three places: the Supabase "Before User Created" hook (`public.hook_umich_only`), the OAuth callback, and the database functions/policies (JWT email check).
- **Recap link**: `events.recap_url`, an optional Instagram or TikTok post (the database accepts no other site). The event page shows it only once the event is over, but the column is public, so it can be read earlier through the API.
- **Site content** (links, FAQ, Featured panel): anyone can read it, only officers change it, through `public.save_*` functions that replace a section in one transaction and refuse to overwrite a newer save. Who edited last is recorded by triggers and only officers can read it.
- **The secret key is used in three files only**: `src/lib/push/send.ts`, to send push notifications (reading other members' devices, logging sent reminders), `src/lib/verified-roblox.ts`, to save the Roblox user ID the server looked up for a member's username (members can't set it: `public.set_verified_roblox_id`), and `src/lib/error-alerts/alert.ts`, to note errors. ESLint refuses any other import of `src/lib/supabase/admin.ts`. Everything else uses the publishable key and runs as the signed-in user under RLS.
- **Raffle**: officers make wheels on an event and spin them on the projector. The database draws every winner (`public.draw_raffle_winner`, pgcrypto random bytes) and the page only animates to it. Who is entered is one function, `private.raffle_eligible`: checked-in regular members, plus committee members, directors or officers (without the Director title) if the wheel includes them. Those three switches are off by default, set when the wheel is made (`public.create_raffle_wheel`) and fixed after; the owner is never entered. Who is still on a wheel is `private.raffle_pool`: anyone already drawn on it (won, or marked "not here") is off that wheel; a new wheel puts everyone back in. Officers read the raffle tables; nobody writes them directly; members get permission denied. The projector shows "First L." only; the full name is fetched for one draw on click.
- **Projector**: one row per event (`public.event_projector`) says what's on; the last officer to pick wins. The window and paired screens get only `private.projector_payload()`, which holds what the room may see (names as "First L.", poll votes only when they may be seen). A paired screen has no account: its key is a random httpOnly cookie, the database keeps only the hash, codes last 10 minutes and work once, and it stops when an officer unpairs it or the event ends. Live messages only say "changed"; every screen also asks again every 3 seconds and keeps its last view if it can't. The timer is part of the same row (`public.control_projector_timer`): the database keeps the time and each screen counts down from what's left, so they all reach zero together. A minute after zero it leaves the screen by itself.
- **Live questions**: officers ask one question at a time on an event's officer page; members checked in to that event get a popup on Check In / Play and send one answer each (`public.answer_event_question`). Answers are anonymous on the site (to officers and other members): `question_answers.sender_id` is stored only for the one-answer rule, the table has no API grants at all, so no screen or officer export can read it. The encrypted weekly backup does include it, sender and all, like every club table. Officers read answers only through `public.list_question_answers`, which never returns the sender. Live updates are empty "changed" broadcasts on private channels: `question:<event>` (checked-in members and officers) and `answers:<event>` (officers only). Officers can delete a question with all its answers (`public.delete_event_question`); an open one disappears from popups and the projector live.
- **Live polls**: officers create polls on an event's officer page (Single choice, Multiple choice with an optional max picks, Rating 1–5 stars, Quiz with one correct option), as drafts, and open one at a time per event. Members checked in to that event vote once in the same popup as live questions (`public.vote_event_poll`, which checks every pick belongs to the poll and the pick limits). Votes are anonymous to everyone, officers included: who voted (`poll_voters`, for the one-vote rule) and one count per option (`private.poll_counts`) are separate tables with no API grants. No row says what one vote was, and every vote rewrites all of its poll's counts, so nothing in the database or a backup links a voter to a pick. Officers get counts only through `public.event_poll_results`, once voting is over and from 5 voters (until then, just how many voted), so watching the bars can't show how one person voted. An officer can turn on **Show results live** for a poll before voting starts; then the counts show during voting, still from 5 voters, and the popup tells voters. A closed poll with votes can't be re-opened. Polls and live questions stop an hour after the event ends, or when it's cancelled or archived (`private.event_is_on`). Members never get results or counts. A quiz's correct option never reaches members until an officer reveals it; then voters' phones say "Correct!" or "Not quite" from the pick that browser tab remembered (`src/lib/quiz-picks.ts`: quizzes only, forgotten once the answer is seen or at sign-out). Live updates are empty broadcasts: `poll:<event>` (checked-in members and officers) and `poll-results:<event>` (officers only). The projector view keeps results hidden until an officer shows them there. The answers projector also has a word cloud, built in the browser from answers that aren't hidden.
- **Deleting an account**: only the owner can, from the officers' member page (`public.owner_delete_account(p_user_id)`; 42501 for anyone else, and never on an owner). Members ask by email. **Attendance is kept**, for verifying attendance with the university: the profile stays (name, uniqname, email) with `deactivated_at` set, and the sign-in account is banned. Raffle wins are kept as prize records. Their nickname, Roblox username, RSVPs, devices, answers, team spots and skipped draws are deleted; their `poll_voters` row stays with no member. `private.is_umich()` is false for them, so an old token can do nothing; anything new that picks people from attendance (like raffles and teams) must also check `deactivated_at is null`, and any new table about members needs a line in `owner_delete_account()`.
  - **Never delete a user in the Supabase dashboard** (Authentication → Users). Use Delete account on the officers' member page. The database refuses it for anyone with attendance or a raffle win, but it would still erase everything else about anyone who has neither.
  - To give someone their sign-in back, in the SQL editor: `update auth.users set banned_until = null where email = 'uniqname@umich.edu'; update public.profiles set deactivated_at = null where uniqname = 'uniqname';`
- **Attendance protection**: attendance is the club's record for the university. Triggers on `attendance` and `raffle_draws` refuse to delete a row or a win, whatever does it (deleting an event or a user, the secret key, the SQL editor). An event with either can't be deleted: officers cancel it (public, marked "Cancelled") or archive it (hidden; attendance still counts) with `events.state`. Only the owner removes a real check-in, with a reason (`public.owner_remove_checkin`). A win already announced to its winner can't be undone by anyone.
- **Audit log**: `private.audit_log` is append-only, one row per action, written with the action itself: check-ins and manual entries removed, manual entries added, skipped raffle wins, roles changed, accounts deleted, exports (CSV and zip; an export that can't be recorded isn't sent), officers marking who is here or left, events edited (what changed), cancelled, archived, restored or deleted, check-in opened and closed, announcements published and cleared, and raffle wheels deleted. Events and announcements are logged by triggers, so a new way to change them is logged too. Only the owner reads it (`public.owner_audit_log`), on each event's page and on Activity log. It covers what's done through the site; it can't see someone reading the database another way.
- **Weekly backup**: runs from a separate private repo as `backup_reader`, a read-only login that can read the club's tables (`public`, `private`), the list of uploaded images, the migration history, and the sign-in tables `auth.users` and `auth.identities` (through `private.backup_auth_rows`). It can't read sessions or tokens. A new table is included by itself.
- **Picking a team**: a member checked in to a live event can join a team with room, switch or leave on the event page (`public.join_event_team`), unless officers locked the teams. Officers can only pick with "Include officers" on, and are spread out (`private.team_join_blocked`). Members see other teams' names and sizes, never who is on them or their links. Changes count toward the RSVP limit below.
- **RSVP limit**: RSVPs are written straight from the browser, so a trigger on `event_rsvps` refuses more than 20 changes per member per 10 minutes (`rate_limited`).
- **Push notifications** are opt-in per device. Devices are saved only through `public.save_push_subscription()`, only for known push services (Apple, Google, Mozilla, Microsoft), and the service worker's re-subscribe endpoint takes same-site JSON only. Notifications never contain the game link.
- **Reminders for people who RSVP'd** (the day before, an hour before) start in the database: every 5 minutes `pg_cron` runs `private.call_for_rsvp_reminders()`, which calls `/api/cron/rsvp-reminders` with a one-time code only when one is due. It's off while `private.reminder_settings.site_url` is null. Everyone else gets the daily reminder (`vercel.json`).

## Local development

```bash
cp .env.example .env.local   # then fill in the publishable key
npm install
npm run dev                  # http://localhost:3000
```

### Demo with fake data

```bash
npm run demo                 # http://localhost:3300/demo
```

Needs Docker running. It starts the local Supabase, **erases the local database**, fills it with made-up people and events, and starts the site with a page to sign in as a fake owner, officer, director, committee member, member or deleted account. It never touches the real project: it overrides `.env.local`, refuses any database that isn't on this computer, and only this computer can open it. Its pages are `*.demo.ts(x)` files, which other builds don't compile (`next.config.ts`, `e2e/prod-build.check.mjs`). It shares the local database with `npm run test:e2e`, so don't run both at once. The browser only talks to `http://localhost:3300`: the database is at `/supabase/*` there, websockets included, so a browser that blocks other local ports works too. `npm run test:demo` checks every button with those ports blocked.

Checks:

```bash
npm run typecheck
npm run lint
npm run test:db    # migrations + security tests in PGlite (in-process Postgres), no Docker needed
npm run build
```

Run the security tests against the hosted project (rolled back, leaves no data):

```bash
npx supabase db query --linked -f supabase/tests/security_test.sql
```

## Applying database changes

```bash
npx supabase login
npx supabase link --project-ref <project-ref>
npx supabase db push
```

## Handing over the site

For the next owner:

- **Never delete users from the Supabase dashboard** (Authentication → Users). Attendance has to stay for university verification: use Delete account on the officers' member page.
- Don't disable the `attendance_protect` or `raffle_draws_protect_wins` triggers, or edit `private.audit_log`.
- Cancel or archive old events; don't try to delete them.

## Making the first officer

Sign in on the site once, then in the Supabase SQL Editor:

```sql
update public.profiles set is_officer = true where uniqname = 'youruniqname';
```

The first officer becomes the owner the same way (`is_owner = true`). After that, the owner adds and removes officers from **Officer → Members**.

## Environment variables

| Name | Value |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase → Project Settings → API Keys → publishable key (or legacy anon key) |
| `NEXT_PUBLIC_SITE_URL` | `http://localhost:3000` locally; `https://robloxatum.vercel.app` on Vercel (used in QR codes) |
| `CRON_SECRET` | Any long random string. Vercel sends it to the daily crons (`/api/keep-alive`, `/api/cron/reminders`), and the site sends it to itself for a save's second refresh (`/api/refresh`) |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Push notifications: `npx web-push generate-vapid-keys`. The public key is built into the site, so redeploy after setting it. Never change them casually: every device would have to turn notifications on again |
| `VAPID_SUBJECT` | Optional. A `mailto:` or `https:` contact for push services; defaults to `NEXT_PUBLIC_SITE_URL` |
| `SUPABASE_SECRET_KEY` | Push notifications, and saving looked-up Roblox user IDs: Supabase → Project Settings → API Keys → secret key. Server only, never `NEXT_PUBLIC_` |
| `RESEND_API_KEY` | Error alerts: a [Resend](https://resend.com) API key with "Sending access" only. Server only |
| `ERROR_ALERT_EMAIL` | Where error alerts go: one address. Without a domain of our own in Resend, it must be the Resend account's own address |

Without the VAPID keys or the secret key, push notifications are simply off (the profile hides the setting).

## Error alerts

When a page, action or route crashes on the live site (`src/instrumentation.ts`), or a page crashes in a visitor's browser (`/api/report-error`), the club gets an email: at once for a new error, then at most once an hour for the same one, 30 a day in all and 10 of them from browsers. The database decides (`public.record_site_error`), and limits browser reports to 5 an hour from one address and 60 in all. Only production sends them, and only with both settings above. Errors the site catches and handles aren't reported, and a site that's completely down can't email. **The site never emails members**: this is the only email it sends.

## Installable app

`src/app/manifest.ts`, the icons in `public/icons/`, `src/app/apple-icon.png` and the iPhone launch screens in `public/splash/` (regenerate all with `python3 -I scripts/make-app-icons.py public/brand public src/app`). `public/sw.js` handles push notifications and shows `public/offline.html` when a page can't load; it caches nothing else. `/install` has the Add to Home Screen steps for iPhone and Android, and members on a phone browser get a "Get the app" bar.
