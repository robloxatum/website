#!/bin/bash
# Two-connection race checks (independent review, L1 and L6), on the LOCAL
# Supabase database only (the Docker container; never production):
#   bash security-audit/attacks/race-checks.sh
# Each case holds one transaction open for 3 s and starts the other 1 s in.
# Expected: the second waits for the first, then gets the safe result.
#   L6  Close first: the answer is refused ("This question is closed"), 0 stored.
#       Answer first: Close waits; 1 answer, closed after it.
#   L1  Push claim first: skip is refused ("This winner was already notified").
#       Skip first: the claim takes nothing; the draw stays skipped, not notified.
set -u
P() { docker exec -i supabase_db_website psql -U postgres -d postgres -v ON_ERROR_STOP=0 -qAt "$@"; }
OFF="select set_config('request.jwt.claims','{\"sub\":\"00000000-0000-0000-0000-0000000099a1\",\"email\":\"raceofficer@umich.edu\",\"role\":\"authenticated\"}',true); set local role authenticated;"
MEM="select set_config('request.jwt.claims','{\"sub\":\"00000000-0000-0000-0000-0000000099a2\",\"email\":\"racemember@umich.edu\",\"role\":\"authenticated\"}',true); set local role authenticated;"
CLEANUP="delete from public.events where id = '00000000-0000-0000-0000-0000000099e1';
delete from auth.users where id in ('00000000-0000-0000-0000-0000000099a1','00000000-0000-0000-0000-0000000099a2','00000000-0000-0000-0000-0000000099a3');"
P -c "$CLEANUP" >/dev/null
P >/dev/null <<'EOF'
insert into auth.users (id, email, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000099a1','raceofficer@umich.edu','{}'),
 ('00000000-0000-0000-0000-0000000099a2','racemember@umich.edu','{}'),
 ('00000000-0000-0000-0000-0000000099a3','racewinner@umich.edu','{}');
update public.profiles set is_officer = true where id = '00000000-0000-0000-0000-0000000099a1';
update public.profiles set full_name = 'Race Winner' where id = '00000000-0000-0000-0000-0000000099a3';
insert into public.events (id, title, starts_at, ends_at) values
 ('00000000-0000-0000-0000-0000000099e1','Race night', now() - interval '1 hour', now() + interval '1 hour');
insert into public.attendance (event_id, user_id) values
 ('00000000-0000-0000-0000-0000000099e1','00000000-0000-0000-0000-0000000099a2'),
 ('00000000-0000-0000-0000-0000000099e1','00000000-0000-0000-0000-0000000099a3');
insert into public.event_questions (id, event_id, text) values
 ('00000000-0000-0000-0000-0000000099b1','00000000-0000-0000-0000-0000000099e1','Race one?');
insert into public.raffle_wheels (id, event_id, name) values
 ('00000000-0000-0000-0000-0000000099c1','00000000-0000-0000-0000-0000000099e1','Race wheel');
insert into public.raffle_draws (id, wheel_id, winner_user_id) values
 ('00000000-0000-0000-0000-0000000099d1','00000000-0000-0000-0000-0000000099c1','00000000-0000-0000-0000-0000000099a3');
EOF
echo "== L6: Close holds its transaction 3s; an answer arrives 1s in =="
( P <<EOF
begin; $OFF select public.close_event_question('00000000-0000-0000-0000-0000000099b1'); select pg_sleep(3); commit;
EOF
) >/dev/null & sleep 1
P <<EOF 2>&1 | grep -v "^$\|set_config\|^0000"
\timing on
begin; $MEM select public.answer_event_question('00000000-0000-0000-0000-0000000099b1','late answer'); commit;
EOF
wait
P -c "select 'answers stored: ' || count(*) from public.question_answers where question_id = '00000000-0000-0000-0000-0000000099b1'"
echo "== L6 reverse: an answer holds its transaction 3s; Close arrives 1s in =="
P -c "insert into public.event_questions (id, event_id, text) values ('00000000-0000-0000-0000-0000000099b2','00000000-0000-0000-0000-0000000099e1','Race two?')" >/dev/null
( P <<EOF
begin; $MEM select public.answer_event_question('00000000-0000-0000-0000-0000000099b2','on time'); select pg_sleep(3); commit;
EOF
) >/dev/null & sleep 1
P <<EOF 2>&1 | grep -v "^$\|set_config\|^0000"
\timing on
begin; $OFF select public.close_event_question('00000000-0000-0000-0000-0000000099b2'); commit;
EOF
wait
P -c "select 'answers stored: ' || count(*) || ', question closed after the answer: ' || bool_and(q.closed_at > a.created_at) from public.question_answers a join public.event_questions q on q.id = a.question_id where q.id = '00000000-0000-0000-0000-0000000099b2'"
echo "== L1: push claim holds its transaction 3s; skip arrives 1s in =="
( P <<EOF
begin; update public.raffle_draws set notified_at = now() where wheel_id = '00000000-0000-0000-0000-0000000099c1' and status = 'won' and notified_at is null; select pg_sleep(3); commit;
EOF
) >/dev/null & sleep 1
P <<EOF 2>&1 | grep -v "^$\|set_config\|^0000"
\timing on
begin; $OFF select public.skip_raffle_draw('00000000-0000-0000-0000-0000000099d1'); commit;
EOF
wait
P -c "select 'draw status: ' || status || ', notified: ' || (notified_at is not null) from public.raffle_draws where id = '00000000-0000-0000-0000-0000000099d1'"
echo "== L1 reverse: skip holds 3s; claim arrives 1s in =="
P -c "insert into public.raffle_draws (id, wheel_id, winner_user_id) values ('00000000-0000-0000-0000-0000000099d2','00000000-0000-0000-0000-0000000099c1','00000000-0000-0000-0000-0000000099a2')" >/dev/null
( P <<EOF
begin; $OFF select public.skip_raffle_draw('00000000-0000-0000-0000-0000000099d2'); select pg_sleep(3); commit;
EOF
) >/dev/null & sleep 1
P <<EOF 2>&1 | grep -v "^$"
\timing on
update public.raffle_draws set notified_at = now() where wheel_id = '00000000-0000-0000-0000-0000000099c1' and status = 'won' and notified_at is null returning 'claimed ' || id;
EOF
wait
P -c "select 'draw status: ' || status || ', notified: ' || (notified_at is not null) from public.raffle_draws where id = '00000000-0000-0000-0000-0000000099d2'"
P -c "$CLEANUP" >/dev/null
