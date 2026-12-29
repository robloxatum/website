-- Security tests for the Roblox at UM schema.
--
-- Runs entirely inside one transaction and ROLLS BACK at the end, so it leaves
-- no data behind. Any failed check raises an exception and aborts the run; if
-- you see "ALL SECURITY TESTS PASSED", every check passed.
--
--   npx supabase db query --local -f supabase/tests/security_test.sql
--   (or: npm run test:db, which needs no Docker). Never run it against production.

begin;

-- A draw locks the teams; most team tests want them open again.
create function pg_temp.draw(p_event_id uuid) returns uuid[] language plpgsql as $$
declare v_placed uuid[];
begin
  v_placed := public.shuffle_event_teams(p_event_id);
  perform public.update_event_team_settings(p_event_id, p_locked => false);
  return v_placed;
end;
$$;

-- Test users. Inserting into auth.users fires the profile trigger.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000000000a', 'officer@umich.edu', '{"full_name":"Olivia Officer"}'),
  ('00000000-0000-0000-0000-00000000000b', 'member@umich.edu',  '{"full_name":"Max Member"}'),
  ('00000000-0000-0000-0000-00000000000c', 'newbie@umich.edu',  '{"name":"Nora Newbie"}'),
  ('00000000-0000-0000-0000-00000000000d', 'outsider@gmail.com', '{}');
-- They signed up with Google: Supabase Auth adds a Google identity right after
-- the user, and the name comes from it.
insert into auth.identities (user_id, provider, provider_id, identity_data)
select u.id, 'google', u.id::text, u.raw_user_meta_data || jsonb_build_object('email', u.email)
  from auth.users u where not exists (select 1 from auth.identities i where i.user_id = u.id);

do $$ begin
  assert (select count(*) from public.profiles where id::text like '00000000-0000-0000-0000-00000000000%') = 3,
    'profiles are created for umich.edu users only';
  assert (select uniqname from public.profiles where id = '00000000-0000-0000-0000-00000000000b') = 'member',
    'uniqname comes from the email';
  assert (select full_name from public.profiles where id = '00000000-0000-0000-0000-00000000000c') = 'Nora Newbie',
    'name falls back to the "name" claim';
  assert (select is_officer from public.profiles where id = '00000000-0000-0000-0000-00000000000b') = false,
    'new members are not officers';
  assert public.hook_umich_only('{"user":{"email":"Someone@UMICH.EDU"}}') = '{}'::jsonb,
    'hook allows umich.edu (any case)';
  assert public.hook_umich_only('{"user":{"email":"someone@gmail.com"}}') ? 'error',
    'hook rejects other domains';
  assert public.hook_umich_only('{"user":{"email":"someone@fakeumich.edu"}}') ? 'error',
    'hook rejects look-alike domains';
end $$;

-- Inside this rolled-back transaction only: make the test officer the sole
-- officer and owner, so the "last officer/owner" rules can be tested on a live
-- database too. (Owner first, so real owners can then be demoted.)
update public.profiles set is_officer = true, is_owner = true where id = '00000000-0000-0000-0000-00000000000a';
update public.profiles set is_owner = false where is_owner and id <> '00000000-0000-0000-0000-00000000000a';
update public.profiles set is_officer = false where is_officer and id <> '00000000-0000-0000-0000-00000000000a';

-------------------------------------------------------------------------------
-- Officer creates events
-------------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;

do $$
declare v_id uuid; v_code text;
begin
  insert into public.events (title, starts_at, ends_at)
  values ('Game Jam Kickoff', now() - interval '1 hour', now() + interval '1 hour')
  returning id into v_id;
  perform set_config('test.e1', v_id::text, true);

  select code into v_code from public.event_codes where event_id = v_id;
  assert v_code ~ '^[A-HJ-NP-Z]{5}$', 'officer sees a 5-letter code without I or O';
  perform set_config('test.code1', v_code, true);

  insert into public.events (title, starts_at, ends_at)
  values ('Last Week Meeting', now() - interval '3 hours', now() - interval '1 hour')
  returning id into v_id;
  perform set_config('test.e2', v_id::text, true);
  perform set_config('test.code2', (select code from public.event_codes where event_id = v_id), true);

  assert public.set_checkin_open(current_setting('test.e1')::uuid, true) = true,
    'officer opens check-in';
  assert (select created_by from public.events where id = v_id) = '00000000-0000-0000-0000-00000000000a',
    'created_by defaults to the officer';

  begin
    insert into public.events (title, starts_at, ends_at, category)
    values ('Bad category', now(), now() + interval '1 hour', 'rave');
    raise exception 'FAIL: invalid category accepted';
  exception when check_violation then null; end;
  begin
    insert into public.events (title, starts_at, ends_at, capacity)
    values ('Bad capacity', now(), now() + interval '1 hour', 0);
    raise exception 'FAIL: zero capacity accepted';
  exception when check_violation then null; end;
  update public.events set category = 'partner', capacity = 40
   where id = current_setting('test.e1')::uuid;
  assert (select category from public.events where id = current_setting('test.e1')::uuid) = 'partner',
    'officers can set a category (including Partner Event)';
  assert (select category from public.events where id = current_setting('test.e2')::uuid) = 'meeting',
    'category defaults to meeting';

  v_code := public.regenerate_event_code(current_setting('test.e1')::uuid);
  assert v_code ~ '^[A-HJ-NP-Z]{5}$', 'officer can regenerate a code';
  perform set_config('test.code1', v_code, true);
end $$;

reset role;

-------------------------------------------------------------------------------
-- Member: can't read codes, can't escalate, can check in exactly once
-------------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;

do $$
declare v_result jsonb; v_rows int;
begin
  assert (select count(*) from public.event_codes) = 0, 'member cannot read any event code';
  assert (select count(*) from public.events where id::text in (current_setting('test.e1'), current_setting('test.e2'))) = 2, 'member can read events';
  assert (select count(*) from public.profiles) = 1, 'member reads only their own profile';

  begin
    insert into public.events (title, starts_at, ends_at) values ('Hack', now(), now() + interval '1 hour');
    raise exception 'FAIL: member created an event';
  exception when insufficient_privilege then null; end;

  begin
    update public.events set title = 'pwned';
    get diagnostics v_rows = row_count;
    assert v_rows = 0, 'member cannot update events';
  exception when insufficient_privilege then null; end;

  begin
    update public.profiles set is_officer = true where id = auth.uid();
    raise exception 'FAIL: member made themselves an officer';
  exception when insufficient_privilege then null; end;

  begin
    update public.profiles set uniqname = 'officer2' where id = auth.uid();
    raise exception 'FAIL: member changed their uniqname';
  exception when insufficient_privilege then null; end;

  update public.profiles set roblox_username = 'Max_Builds' where id = auth.uid();
  assert (select roblox_username from public.profiles where id = auth.uid()) = 'Max_Builds',
    'member can edit their own Roblox username';

  update public.profiles set roblox_username = 'Hacked' where id = '00000000-0000-0000-0000-00000000000a';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'member cannot edit someone else''s profile';

  begin
    insert into public.attendance (event_id, user_id) values (current_setting('test.e1')::uuid, auth.uid());
    raise exception 'FAIL: member inserted attendance directly';
  exception when insufficient_privilege then null; end;

  begin
    perform public.set_officer(auth.uid(), true);
    raise exception 'FAIL: member called set_officer';
  exception when insufficient_privilege then null; end;

  begin
    perform public.regenerate_event_code(current_setting('test.e1')::uuid);
    raise exception 'FAIL: member regenerated a code';
  exception when insufficient_privilege then null; end;

  begin
    perform public.set_checkin_open(current_setting('test.e1')::uuid, false);
    raise exception 'FAIL: member toggled check-in';
  exception when insufficient_privilege then null; end;

  v_result := public.check_in('ZZZZZ');
  if current_setting('test.code1') = 'ZZZZZ' then v_result := public.check_in('YYYYY'); end if;
  assert v_result ->> 'status' = 'invalid_code', 'wrong code is rejected';
  assert v_result ->> 'event_title' is null, 'wrong code reveals nothing';

  v_result := public.check_in('IOIOI');
  assert v_result ->> 'status' = 'invalid_code', 'malformed code is rejected';

  v_result := public.check_in(' ' || lower(current_setting('test.code1')) || ' ');
  assert v_result ->> 'status' = 'ok', 'correct code checks in (case and spaces ignored)';
  assert v_result ->> 'event_title' = 'Game Jam Kickoff', 'check-in returns the event title';
  assert not (v_result ? 'code'), 'check-in never returns a code';
  assert v_result -> 'event' ->> 'id' = current_setting('test.e1'), 'check-in returns the event id';
  assert v_result -> 'event' ->> 'category' = 'partner', 'check-in returns the event category';
  assert v_result -> 'event' ? 'starts_at' and v_result -> 'event' ? 'location', 'check-in returns date and place';
  assert position(current_setting('test.code1') in v_result::text) = 0, 'the code appears nowhere in the result';

  v_result := public.check_in(current_setting('test.code1'));
  assert v_result ->> 'status' = 'already_checked_in', 'second check-in is refused';

  assert (select count(*) from public.attendance) = 1, 'member sees only their own attendance';

  begin
    delete from public.attendance;
    raise exception 'FAIL: member could delete attendance';
  exception when insufficient_privilege then null; end;

  assert (select count(*) from public.member_attendance) = 1, 'member sees only their own totals row';
  assert (select total_attendance from public.member_attendance) = 1, 'member total is 1';
end $$;

reset role;

-------------------------------------------------------------------------------
-- Closed check-in and auto-close at the end time
-------------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert public.set_checkin_open(current_setting('test.e1')::uuid, false) = false, 'officer closes check-in';
  -- Event 2 was opened before it ended (no manual reopen), so it auto-closed.
  update public.events set checkin_open = true, checkin_reopened = false
   where id = current_setting('test.e2')::uuid;
end $$;
reset role;

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000c","email":"newbie@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_result jsonb;
begin
  v_result := public.check_in(current_setting('test.code1'));
  assert v_result ->> 'status' = 'closed', 'closed check-in is refused';
  v_result := public.check_in(current_setting('test.code2'));
  assert v_result ->> 'status' = 'closed', 'check-in auto-closes at the end time';
end $$;
reset role;

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert public.set_checkin_open(current_setting('test.e2')::uuid, true) = true,
    'officer can reopen check-in after the end time';
  assert (select checkin_reopened from public.events where id = current_setting('test.e2')::uuid),
    'reopen after the end time is recorded';
  assert (select checkin_reopened_until = now() + interval '1 hour' from public.events where id = current_setting('test.e2')::uuid),
    'reopened check-in has an end';
end $$;
reset role;

-- An hour later it has closed itself. (Undone right after.)
do $$
declare v_e uuid := current_setting('test.e2')::uuid;
begin
  update public.events set checkin_reopened_until = now() - interval '1 second' where id = v_e;
  assert not public.checkin_is_open((select e from public.events e where e.id = v_e)), 'reopened check-in closes after an hour';
  -- Reopened before this rule existed: closed too, not open for good.
  update public.events set checkin_reopened_until = null where id = v_e;
  assert not public.checkin_is_open((select e from public.events e where e.id = v_e)), 'reopened with no end is closed';
  update public.events set checkin_reopened_until = now() + interval '1 hour' where id = v_e;
end $$;

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000c","email":"newbie@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_result jsonb; i int;
begin
  v_result := public.check_in(current_setting('test.code2'));
  assert v_result ->> 'status' = 'ok', 'manually reopened check-in works after the end time';

  -- Rate limit: 10 wrong codes in 10 minutes, then everything is refused.
  for i in 1..10 loop
    v_result := public.check_in('QQQQ' || chr(65 + i));
  end loop;
  v_result := public.check_in(current_setting('test.code1'));
  assert v_result ->> 'status' = 'rate_limited', 'too many wrong codes are rate limited';
end $$;
reset role;

-------------------------------------------------------------------------------
-- Signed-out visitors and non-umich accounts
-------------------------------------------------------------------------------
-- An ended event with exactly 10 check-ins (the public threshold). Removed
-- again right after the signed-out checks, so later counts aren't affected.
do $$
declare v_id uuid;
begin
  insert into public.events (title, starts_at, ends_at)
  values ('Big Past Meeting', now() - interval '5 hours', now() - interval '4 hours')
  returning id into v_id;
  perform set_config('test.e10', v_id::text, true);
  insert into auth.users (id, email, raw_user_meta_data)
  select ('00000000-0000-0000-0000-0000000010' || lpad(i::text, 2, '0'))::uuid,
         'count' || i || '@umich.edu', '{"full_name":"Count Tester"}'
    from generate_series(1, 10) i;
  insert into auth.identities (user_id, provider, provider_id, identity_data)
  select u.id, 'google', u.id::text, u.raw_user_meta_data || jsonb_build_object('email', u.email)
    from auth.users u where not exists (select 1 from auth.identities i where i.user_id = u.id);
  insert into public.attendance (event_id, user_id)
  select v_id, ('00000000-0000-0000-0000-0000000010' || lpad(i::text, 2, '0'))::uuid
    from generate_series(1, 10) i;
end $$;

select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
do $$ begin
  assert not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname = 'public' and p.proname = 'public_stats'),
    'site-wide public totals are no longer exposed';
  assert not exists (select 1 from public.public_past_event_counts()
                      where event_id = current_setting('test.e2')::uuid),
    'past events with fewer than 10 check-ins hide their count';
  assert (select attendance from public.public_past_event_counts()
           where event_id = current_setting('test.e10')::uuid) = 10,
    'past events with 10 or more check-ins expose an aggregate count';
  assert not exists (select 1 from public.public_past_event_counts()
                      where event_id = current_setting('test.e1')::uuid),
    'live/upcoming events never expose attendance counts';
  assert (select count(*) from information_schema.columns
           where table_schema = 'public' and table_name = 'events' and column_name = 'capacity') = 1,
    'capacity column exists';
  assert (select count(*) from public.events) >= 2, 'anyone can read events';
  begin
    perform count(*) from public.event_codes;
    raise exception 'FAIL: anon read event codes';
  exception when insufficient_privilege then null; end;
  begin
    perform public.check_in('ABCDE');
    raise exception 'FAIL: anon called check_in';
  exception when insufficient_privilege then null; end;
  begin
    perform count(*) from public.profiles;
    raise exception 'FAIL: anon read profiles';
  exception when insufficient_privilege then null; end;
  begin
    perform count(*) from public.attendance;
    raise exception 'FAIL: anon read attendance';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

alter table public.attendance disable trigger attendance_protect; -- test data clean-up only
delete from public.events where id = current_setting('test.e10')::uuid;
alter table public.attendance enable trigger attendance_protect;
delete from auth.users where email like 'count%@umich.edu';

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000d","email":"outsider@gmail.com","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert public.check_in(current_setting('test.code1')) ->> 'status' = 'not_umich',
    'non-umich accounts cannot check in';
end $$;
reset role;

-------------------------------------------------------------------------------
-- Officer management: owners only. a is the owner (and only officer) here.
-------------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.set_officer('00000000-0000-0000-0000-00000000000b', true);
  assert (select is_officer from public.profiles where id = '00000000-0000-0000-0000-00000000000b'),
    'an owner can make someone an officer';
  assert (select count(*) from public.profiles where id::text like '00000000-0000-0000-0000-00000000000_') = 3, 'officer reads all profiles';
  assert (select count(*) from public.attendance where event_id::text in (current_setting('test.e1'), current_setting('test.e2'))) = 2, 'officer reads all attendance';
  assert (select is_owner from public.member_attendance where id = auth.uid()), 'owners show in the members view';

  begin
    perform public.set_officer(auth.uid(), false);
    raise exception 'FAIL: owner removed as an officer';
  exception when raise_exception then
    if sqlerrm like 'FAIL:%' then raise; end if;
  end;
  begin
    update public.profiles set is_owner = false where id = auth.uid();
    raise exception 'FAIL: owner changed is_owner through the API';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- b: an officer, not an owner. Keeps every officer permission but can't
-- make or remove officers, or make themselves an owner.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.event_codes where event_id::text in (current_setting('test.e1'), current_setting('test.e2'))) = 2, 'a promoted officer can read codes';
  begin
    perform public.set_officer('00000000-0000-0000-0000-00000000000c', true);
    raise exception 'FAIL: officer made someone an officer';
  exception when insufficient_privilege then null; end;
  begin
    perform public.set_officer('00000000-0000-0000-0000-00000000000a', false);
    raise exception 'FAIL: officer removed an owner';
  exception when insufficient_privilege then null; end;
  begin
    perform public.set_officer(auth.uid(), false);
    raise exception 'FAIL: officer removed an officer';
  exception when insufficient_privilege then null; end;
  begin
    update public.profiles set is_owner = true where id = auth.uid();
    raise exception 'FAIL: officer made themselves an owner';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  assert not (select is_officer from public.profiles where id = '00000000-0000-0000-0000-00000000000c'),
    'officers'' set_officer calls changed nothing';
  assert (select is_officer and is_owner from public.profiles where id = '00000000-0000-0000-0000-00000000000a'),
    'the owner is still an owner and officer';
end $$;

-- Owners are set only with SQL. The last owner can never be demoted or deleted.
do $$ begin
  begin
    update public.profiles set is_owner = false where id = '00000000-0000-0000-0000-00000000000a';
    raise exception 'FAIL: demoted the last owner';
  exception when raise_exception then
    if sqlerrm like 'FAIL:%' then raise; end if;
  end;
  begin
    delete from public.profiles where id = '00000000-0000-0000-0000-00000000000a';
    raise exception 'FAIL: deleted the last owner';
  exception when raise_exception then
    if sqlerrm like 'FAIL:%' then raise; end if;
  end;
  begin
    update public.profiles set is_owner = true where id = '00000000-0000-0000-0000-00000000000c';
    raise exception 'FAIL: owner who isn''t an officer';
  exception when check_violation then null; end;
end $$;
-- Hand ownership from a to b (as SQL in Supabase would).
update public.profiles set is_owner = true where id = '00000000-0000-0000-0000-00000000000b';
update public.profiles set is_owner = false where id = '00000000-0000-0000-0000-00000000000a';

-- b, now the owner: removes a as an officer; can't remove themselves.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.set_officer('00000000-0000-0000-0000-00000000000a', false);
  assert not (select is_officer from public.profiles where id = '00000000-0000-0000-0000-00000000000a'),
    'an owner can remove an officer';
  begin
    perform public.set_officer('00000000-0000-0000-0000-00000000000b', false);
    raise exception 'FAIL: removed the last officer/owner';
  exception when raise_exception then
    if sqlerrm like 'FAIL:%' then raise; end if;
  end;
  assert (select is_officer from public.profiles where id = auth.uid()), 'last officer is still an officer';
end $$;
reset role;

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.event_codes) = 0, 'a removed officer can no longer read codes';
end $$;
reset role;

-------------------------------------------------------------------------------
-- Live count broadcasts (officers only, count only)
-------------------------------------------------------------------------------
do $$
declare v_payload jsonb;
begin
  select payload into v_payload from realtime.messages
   where topic = 'attendance:' || current_setting('test.e1') and event = 'count'
   order by inserted_at desc, id desc limit 1;
  assert (v_payload ->> 'count')::int = 1, 'a check-in broadcasts the new count';
  assert not (v_payload ?| array['user_id', 'uniqname', 'full_name']), 'broadcast carries no member data';
end $$;

select private.remove_attendance(current_setting('test.e2')::uuid, '00000000-0000-0000-0000-00000000000c', 'manual_entry_removed', null);
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_payload jsonb;
begin
  -- b is the remaining officer at this point.
  perform set_config('realtime.topic', 'attendance:' || current_setting('test.e2'), true);
  select payload into v_payload from realtime.messages
   where topic = realtime.topic() order by inserted_at desc, id desc limit 1;
  assert (v_payload ->> 'count')::int = 0, 'removing a check-in broadcasts the new count, and officers can receive it';
end $$;
reset role;

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000c","email":"newbie@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform set_config('realtime.topic', 'attendance:' || current_setting('test.e2'), true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) = 0,
    'members cannot receive live counts';
end $$;
reset role;

-------------------------------------------------------------------------------
-- Event flyers: events.flyer_* checks and the "event-flyers" Storage policies.
-- Objects are inserted with SQL (as the Storage API does); deletes need
-- storage.allow_delete_query, which Supabase requires for direct SQL deletes.
-------------------------------------------------------------------------------
do $$ begin
  assert (select public and file_size_limit = 5242880 and allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp']
            from storage.buckets where id = 'event-flyers'),
    'event-flyers bucket is public, 5 MB max, PNG/JPEG/WebP only';
  assert (select is_officer from public.profiles where id = '00000000-0000-0000-0000-00000000000b'),
    'flyer tests expect b to be an officer here';
  assert not (select is_officer from public.profiles where id = '00000000-0000-0000-0000-00000000000c'),
    'flyer tests expect c to be a member here';
end $$;

-- Officer: upload, list, replace; flyer columns on an event.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_id uuid;
begin
  insert into storage.objects (bucket_id, name) values ('event-flyers', '11111111-1111-4111-8111-111111111111.png');
  assert (select count(*) from storage.objects where bucket_id = 'event-flyers') = 1, 'officers can upload and list flyers';

  begin
    insert into storage.objects (bucket_id, name) values ('event-flyers', '../escape.png');
    raise exception 'FAIL: officer uploaded a flyer with a bad name';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects (bucket_id, name) values ('event-flyers', '33333333-3333-4333-8333-333333333333.gif');
    raise exception 'FAIL: officer uploaded a non-PNG/JPG flyer name';
  exception when insufficient_privilege then null; end;

  update storage.objects set name = '22222222-2222-4222-8222-222222222222.jpg'
   where bucket_id = 'event-flyers' and name = '11111111-1111-4111-8111-111111111111.png';
  assert exists (select 1 from storage.objects where name = '22222222-2222-4222-8222-222222222222.jpg'),
    'officers can replace flyers';
  begin
    update storage.objects set name = '../escape.jpg' where name = '22222222-2222-4222-8222-222222222222.jpg';
    raise exception 'FAIL: officer renamed a flyer to a bad name';
  exception when insufficient_privilege then null; end;

  insert into public.events (title, starts_at, ends_at, flyer_path, flyer_width, flyer_height)
  values ('Flyer Night', now() + interval '1 day', now() + interval '1 day 2 hours',
          '22222222-2222-4222-8222-222222222222.jpg', 1080, 1350)
  returning id into v_id;
  perform set_config('test.flyer_event', v_id::text, true);

  begin
    update public.events set flyer_path = '../x.png' where id = v_id;
    raise exception 'FAIL: flyer_path accepted a bad path';
  exception when check_violation then null; end;
  begin
    update public.events set flyer_path = null where id = v_id;
    raise exception 'FAIL: flyer size kept without a flyer';
  exception when check_violation then null; end;
  begin
    update public.events set flyer_width = 0 where id = v_id;
    raise exception 'FAIL: flyer_width accepted 0';
  exception when check_violation then null; end;

  update public.events set flyer_path = null, flyer_width = null, flyer_height = null where id = v_id;
  update public.events set flyer_path = '22222222-2222-4222-8222-222222222222.jpg', flyer_width = 1080, flyer_height = 1350
   where id = v_id;
  assert (select flyer_height from public.events where id = v_id) = 1350, 'officers can set and remove an event flyer';
end $$;
reset role;

-- Member: can see the flyer on the event, but cannot touch Storage or the event.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000c","email":"newbie@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_rows int;
begin
  assert (select flyer_path from public.events where id = current_setting('test.flyer_event')::uuid)
    = '22222222-2222-4222-8222-222222222222.jpg', 'members can read an event flyer path';
  assert (select count(*) from storage.objects where bucket_id = 'event-flyers') = 0, 'members cannot list flyers';

  begin
    insert into storage.objects (bucket_id, name) values ('event-flyers', '44444444-4444-4444-8444-444444444444.png');
    raise exception 'FAIL: member uploaded a flyer';
  exception when insufficient_privilege then null; end;

  update storage.objects set name = '44444444-4444-4444-8444-444444444444.png' where bucket_id = 'event-flyers';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'members cannot replace flyers';

  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.objects where bucket_id = 'event-flyers';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'members cannot delete flyers';
  perform set_config('storage.allow_delete_query', 'false', true);

  update public.events set flyer_path = null, flyer_width = null, flyer_height = null
   where id = current_setting('test.flyer_event')::uuid;
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'members cannot remove an event flyer';
end $$;
reset role;

-- Anonymous: same, read-only.
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
do $$
declare v_rows int;
begin
  assert (select flyer_path from public.events where id = current_setting('test.flyer_event')::uuid)
    = '22222222-2222-4222-8222-222222222222.jpg', 'anyone can read an event flyer path';
  assert (select count(*) from storage.objects where bucket_id = 'event-flyers') = 0, 'anon cannot list flyers';

  begin
    insert into storage.objects (bucket_id, name) values ('event-flyers', '55555555-5555-4555-8555-555555555555.png');
    raise exception 'FAIL: anon uploaded a flyer';
  exception when insufficient_privilege then null; end;

  update storage.objects set name = '55555555-5555-4555-8555-555555555555.png' where bucket_id = 'event-flyers';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'anon cannot replace flyers';

  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.objects where bucket_id = 'event-flyers';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'anon cannot delete flyers';
  perform set_config('storage.allow_delete_query', 'false', true);
end $$;
reset role;

-- The replace and delete policies on their own: members and anon normally
-- can't even list flyers, which already hides every row from UPDATE/DELETE.
-- Let everyone list them (test-only policy, dropped below and rolled back),
-- so only the replace/delete policies can stop the writes.
create policy "TEST ONLY: everyone lists flyers" on storage.objects
  for select to anon, authenticated using (bucket_id = 'event-flyers');

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000c","email":"newbie@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_rows int;
begin
  assert (select count(*) from storage.objects where bucket_id = 'event-flyers') = 1, 'test-only listing policy works';
  update storage.objects set name = '44444444-4444-4444-8444-444444444444.png' where bucket_id = 'event-flyers';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'replace policy alone stops members';
  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.objects where bucket_id = 'event-flyers';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'delete policy alone stops members';
  perform set_config('storage.allow_delete_query', 'false', true);
end $$;
reset role;

select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
do $$
declare v_rows int;
begin
  assert (select count(*) from storage.objects where bucket_id = 'event-flyers') = 1, 'test-only listing policy works (anon)';
  update storage.objects set name = '55555555-5555-4555-8555-555555555555.png' where bucket_id = 'event-flyers';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'replace policy alone stops anon';
  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.objects where bucket_id = 'event-flyers';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'delete policy alone stops anon';
  perform set_config('storage.allow_delete_query', 'false', true);
end $$;
reset role;

drop policy "TEST ONLY: everyone lists flyers" on storage.objects;

-- Officer: delete.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_rows int;
begin
  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.objects where bucket_id = 'event-flyers' and name = '22222222-2222-4222-8222-222222222222.jpg';
  get diagnostics v_rows = row_count;
  assert v_rows = 1, 'officers can delete flyers';
  perform set_config('storage.allow_delete_query', 'false', true);
end $$;
reset role;

-------------------------------------------------------------------------------
-- Event covers: events.cover_* checks and covers/ names in the same bucket.
-------------------------------------------------------------------------------

-- Officer: upload a cover, bad names rejected, cover columns on an event.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_id uuid := current_setting('test.flyer_event')::uuid;
begin
  insert into storage.objects (bucket_id, name) values ('event-flyers', 'covers/66666666-6666-4666-8666-666666666666.webp');
  insert into storage.objects (bucket_id, name) values ('event-flyers', 'covers/77777777-7777-4777-8777-777777777777.jpg');
  assert (select count(*) from storage.objects where bucket_id = 'event-flyers' and name like 'covers/%') = 2,
    'officers can upload covers';

  begin
    insert into storage.objects (bucket_id, name) values ('event-flyers', 'covers/../88888888-8888-4888-8888-888888888888.webp');
    raise exception 'FAIL: officer uploaded a cover with a bad name';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects (bucket_id, name) values ('event-flyers', 'covers/88888888-8888-4888-8888-888888888888.gif');
    raise exception 'FAIL: officer uploaded a non-image cover name';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects (bucket_id, name) values ('event-flyers', '88888888-8888-4888-8888-888888888888.webp');
    raise exception 'FAIL: officer uploaded a WebP flyer at the bucket root';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects (bucket_id, name) values ('event-flyers', 'other/88888888-8888-4888-8888-888888888888.png');
    raise exception 'FAIL: officer uploaded into another folder';
  exception when insufficient_privilege then null; end;
  begin
    update storage.objects set name = 'covers/x.webp'
     where bucket_id = 'event-flyers' and name = 'covers/77777777-7777-4777-8777-777777777777.jpg';
    raise exception 'FAIL: officer renamed a cover to a bad name';
  exception when insufficient_privilege then null; end;

  begin
    update public.events set cover_path = '66666666-6666-4666-8666-666666666666.webp', cover_width = 1600, cover_height = 800 where id = v_id;
    raise exception 'FAIL: cover_path accepted a name outside covers/';
  exception when check_violation then null; end;
  begin
    update public.events set cover_path = 'covers/66666666-6666-4666-8666-666666666666.webp', cover_width = 1000, cover_height = 500 where id = v_id;
    raise exception 'FAIL: cover smaller than 1200 x 600 accepted';
  exception when check_violation then null; end;
  begin
    update public.events set cover_width = 1600, cover_height = 800 where id = v_id;
    raise exception 'FAIL: cover size kept without a cover';
  exception when check_violation then null; end;
  begin
    update public.events set flyer_path = '88888888-8888-4888-8888-888888888888.webp' where id = v_id;
    raise exception 'FAIL: flyer_path accepted WebP';
  exception when check_violation then null; end;

  update public.events set cover_path = 'covers/66666666-6666-4666-8666-666666666666.webp', cover_width = 1600, cover_height = 800
   where id = v_id;
  assert (select cover_width from public.events where id = v_id) = 1600, 'officers can set an event cover';
end $$;
reset role;

-- Member and anon: can read the cover path, cannot upload, rename or delete covers.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000c","email":"newbie@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_rows int;
begin
  assert (select cover_path from public.events where id = current_setting('test.flyer_event')::uuid)
    = 'covers/66666666-6666-4666-8666-666666666666.webp', 'members can read an event cover path';
  begin
    insert into storage.objects (bucket_id, name) values ('event-flyers', 'covers/99999999-9999-4999-8999-999999999999.webp');
    raise exception 'FAIL: member uploaded a cover';
  exception when insufficient_privilege then null; end;
  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.objects where bucket_id = 'event-flyers' and name like 'covers/%';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'members cannot delete covers';
  perform set_config('storage.allow_delete_query', 'false', true);
  update public.events set cover_path = null, cover_width = null, cover_height = null
   where id = current_setting('test.flyer_event')::uuid;
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'members cannot remove an event cover';
end $$;
reset role;

select set_config('request.jwt.claims', '', true);
set local role anon;
do $$ begin
  assert (select cover_path from public.events where id = current_setting('test.flyer_event')::uuid)
    = 'covers/66666666-6666-4666-8666-666666666666.webp', 'anyone can read an event cover path';
  begin
    insert into storage.objects (bucket_id, name) values ('event-flyers', 'covers/99999999-9999-4999-8999-999999999999.webp');
    raise exception 'FAIL: anon uploaded a cover';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Officer: delete a cover file.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_rows int;
begin
  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.objects where bucket_id = 'event-flyers' and name = 'covers/77777777-7777-4777-8777-777777777777.jpg';
  get diagnostics v_rows = row_count;
  assert v_rows = 1, 'officers can delete covers';
  perform set_config('storage.allow_delete_query', 'false', true);
end $$;
reset role;

-------------------------------------------------------------------------------
-- Roblox user ID (avatars): only the member and officers can read it.
-------------------------------------------------------------------------------
do $$ begin
  assert (select is_officer from public.profiles where id = '00000000-0000-0000-0000-00000000000b'),
    'roblox tests expect b to be an officer here';
  assert not (select is_officer from public.profiles where id = '00000000-0000-0000-0000-00000000000c'),
    'roblox tests expect c to be a member here';
end $$;

-- Member: saves their own ID, can't see anyone else's, can't set someone else's.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000c","email":"newbie@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_rows int;
begin
  update public.profiles set roblox_username = 'Nora_Builds', roblox_user_id = 1234567 where id = auth.uid();
  assert (select roblox_username = 'Nora_Builds' and roblox_user_id is null from public.profiles where id = auth.uid()),
    'members save their username, but not a Roblox user ID of their own choosing';
  begin
    perform public.set_verified_roblox_id(auth.uid(), 'Nora_Builds', 1234567);
    raise exception 'FAIL: a member called set_verified_roblox_id';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
set local role service_role;
do $$ begin
  assert not public.set_verified_roblox_id('00000000-0000-0000-0000-00000000000c', 'Someone_Else', 99), 'an ID for another username is not saved';
  assert public.set_verified_roblox_id('00000000-0000-0000-0000-00000000000c', 'nora_builds', 1234567), 'the site''s server saves the ID it looked up';
end $$;
reset role;
set local role authenticated;
do $$
declare v_rows int;
begin
  update public.profiles set nickname = 'Nora', roblox_username = 'NORA_BUILDS', roblox_user_id = 42 where id = auth.uid();
  assert (select roblox_user_id from public.profiles where id = auth.uid()) = 1234567, 'the same username keeps its looked-up ID';

  assert (select count(*) from public.profiles where id <> auth.uid()) = 0,
    'members cannot read other profiles (or their Roblox user IDs)';
  assert (select count(*) from public.member_attendance where id <> auth.uid()) = 0,
    'members cannot read other Roblox user IDs through the members view';

  update public.profiles set roblox_user_id = 7654321 where id = '00000000-0000-0000-0000-00000000000b';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'members cannot set someone else''s Roblox user ID';

  update public.profiles set roblox_username = null where id = auth.uid();
  assert (select roblox_user_id is null from public.profiles where id = auth.uid()), 'no username, no Roblox user ID';
end $$;
reset role;
update public.profiles set roblox_username = 'Nora_Builds', roblox_user_id = 1234567 where id = '00000000-0000-0000-0000-00000000000c';

-- Officer: reads members' Roblox user IDs (table and members view).
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select roblox_user_id from public.profiles where id = '00000000-0000-0000-0000-00000000000c') = 1234567,
    'officers can read members'' Roblox user IDs';
  assert (select roblox_user_id from public.member_attendance where id = '00000000-0000-0000-0000-00000000000c') = 1234567,
    'officers see Roblox user IDs in the members view';
end $$;
reset role;

-- Anon: no access to profiles at all.
select set_config('request.jwt.claims', '', true);
set local role anon;
do $$ begin
  begin
    perform roblox_user_id from public.profiles;
    raise exception 'FAIL: anon read profiles';
  exception when insufficient_privilege then null; end;
  begin
    perform roblox_user_id from public.member_attendance;
    raise exception 'FAIL: anon read the members view';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-------------------------------------------------------------------------------
-- Game servers: shared setup (a live, a future and an ended event).
-------------------------------------------------------------------------------

-- Setup (as the test runner, bypassing RLS): a live, a future and an ended
-- event; member c is checked in to all three (member a to none).
do $$
declare v_live uuid; v_future uuid; v_ended uuid;
begin
  insert into public.events (title, starts_at, ends_at) values ('Game live', now() - interval '30 minutes', now() + interval '1 hour') returning id into v_live;
  insert into public.events (title, starts_at, ends_at) values ('Game later', now() + interval '1 day', now() + interval '1 day 2 hours') returning id into v_future;
  insert into public.events (title, starts_at, ends_at) values ('Game over', now() - interval '3 hours', now() - interval '1 hour') returning id into v_ended;
  insert into public.attendance (event_id, user_id) values
    (v_live, '00000000-0000-0000-0000-00000000000c'),
    (v_future, '00000000-0000-0000-0000-00000000000c'),
    (v_ended, '00000000-0000-0000-0000-00000000000c');
  perform set_config('test.g_live', v_live::text, true);
  perform set_config('test.g_future', v_future::text, true);
  perform set_config('test.g_ended', v_ended::text, true);
  assert (select is_officer from public.profiles where id = '00000000-0000-0000-0000-00000000000b'),
    'game link tests expect b to be an officer here';
  assert not (select is_officer from public.profiles where id = '00000000-0000-0000-0000-00000000000c'),
    'game link tests expect c to be a member here';
end $$;

-------------------------------------------------------------------------------
-- Game servers (several per event): officers write; checked-in members read
-- only while live; max 10 per event; reorder; "Full".
-------------------------------------------------------------------------------

-- Setup (as the test runner): an event for the 10-server cap; officer b is
-- checked in to the live event too, after member c (for my_checkin_order).
do $$
declare v_cap uuid;
begin
  insert into public.events (title, starts_at, ends_at) values ('Servers cap', now() - interval '10 minutes', now() + interval '1 hour') returning id into v_cap;
  perform set_config('test.g_cap', v_cap::text, true);
  insert into public.attendance (event_id, user_id, checked_in_at)
  values (current_setting('test.g_live')::uuid, '00000000-0000-0000-0000-00000000000b', now() + interval '1 second');
  -- Servers on the future and ended events, which members must not see.
  insert into public.event_game_servers (event_id, url, label) values
    (current_setting('test.g_future')::uuid, 'https://roblox.com/games/1', 'Later'),
    (current_setting('test.g_ended')::uuid, 'https://roblox.com/games/2', 'Over');
  assert to_regclass('public.event_game_links') is null, 'the old single-link table is gone';
end $$;

-- Officer: add, edit, mark full, reorder, cap, bad input; broadcasts stay empty.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_live uuid := current_setting('test.g_live')::uuid;
  v_cap uuid := current_setting('test.g_cap')::uuid;
  v_red uuid; v_over uuid; v_rows int;
begin
  insert into public.event_game_servers (event_id, url, label, position)
  values (v_live, 'https://www.roblox.com/share?code=red&type=Server', 'Team Red', 0) returning id into v_red;
  insert into public.event_game_servers (event_id, url, label, position)
  values (v_live, 'https://roblox.com/games/1/Overflow', 'Overflow', 1) returning id into v_over;
  assert (select updated_by from public.event_game_servers where id = v_red) = '00000000-0000-0000-0000-00000000000b',
    'updated_by defaults to the officer';

  update public.event_game_servers set url = 'https://www.roblox.com/share?code=red2&type=Server', label = 'Team Red 2' where id = v_red;
  update public.event_game_servers set is_full = true where id = v_over;
  assert (select is_full from public.event_game_servers where id = v_over), 'officers can mark a server full';

  perform public.reorder_game_servers(v_live, array[v_over, v_red]);
  assert (select position from public.event_game_servers where id = v_over) = 0
     and (select position from public.event_game_servers where id = v_red) = 1,
    'officers can reorder servers';

  begin
    insert into public.event_game_servers (event_id, url) values (v_live, 'https://roblox.com/games/1');
    raise exception 'FAIL: server without a label accepted';
  exception when not_null_violation then null; end;
  begin
    update public.event_game_servers set url = 'https://evil.example/roblox.com/games/1' where id = v_red;
    raise exception 'FAIL: non-roblox.com server accepted';
  exception when check_violation then null; end;
  begin
    update public.event_game_servers set url = 'https://roblox.com.evil.example/games/1' where id = v_red;
    raise exception 'FAIL: look-alike host accepted';
  exception when check_violation then null; end;
  begin
    update public.event_game_servers set url = 'http://www.roblox.com/games/1' where id = v_red;
    raise exception 'FAIL: http server accepted';
  exception when check_violation then null; end;
  begin
    update public.event_game_servers set url = 'javascript:alert(1)//https://roblox.com/' where id = v_red;
    raise exception 'FAIL: javascript: server accepted';
  exception when check_violation then null; end;
  begin
    update public.event_game_servers set label = repeat('x', 61) where id = v_red;
    raise exception 'FAIL: 61-character label accepted';
  exception when check_violation then null; end;
  begin
    update public.event_game_servers set label = E'Team\nRed' where id = v_red;
    raise exception 'FAIL: label with a line break accepted';
  exception when check_violation then null; end;
  begin
    update public.event_game_servers set label = '' where id = v_red;
    raise exception 'FAIL: empty label accepted';
  exception when check_violation then null; end;
  begin
    update public.event_game_servers set event_id = v_cap where id = v_red;
    raise exception 'FAIL: server moved to another event';
  exception when check_violation then null; end;

  for i in 1..10 loop
    insert into public.event_game_servers (event_id, url, label, position) values (v_cap, 'https://roblox.com/games/' || i, 'Server ' || i, i);
  end loop;
  begin
    insert into public.event_game_servers (event_id, url, label) values (v_cap, 'https://roblox.com/games/11', 'Server 11');
    raise exception 'FAIL: 11th server accepted';
  exception when check_violation then null; end;
  delete from public.event_game_servers where event_id = v_cap;
  get diagnostics v_rows = row_count;
  assert v_rows = 10, 'officers can remove servers';

  perform set_config('realtime.topic', 'game:' || v_live, true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) >= 4,
    'officers receive game server changes';
  assert not exists (select 1 from realtime.messages where topic like 'game:%' and payload::text ilike '%roblox%'),
    'game server broadcasts never contain a link';
  perform set_config('test.s_red', v_red::text, true);
end $$;
reset role;

-- Checked-in member: reads the live event's servers only; can't write or reorder.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000c","email":"newbie@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_rows int; v_live uuid := current_setting('test.g_live')::uuid; v_red uuid := current_setting('test.s_red')::uuid;
begin
  assert (select count(*) from public.event_game_servers where event_id = v_live) = 2,
    'checked-in members can read every server while the event is live';
  assert (select is_full from public.event_game_servers where label = 'Overflow'), 'members see which servers are full';
  assert not exists (select 1 from public.event_game_servers where event_id = current_setting('test.g_future')::uuid),
    'members cannot read servers before the event starts';
  assert not exists (select 1 from public.event_game_servers where event_id = current_setting('test.g_ended')::uuid),
    'members cannot read servers after the event ends';

  assert public.my_checkin_order(v_live) = 1, 'my_checkin_order: first in is 1';
  assert public.my_checkin_order(current_setting('test.g_future')::uuid) is null,
    'my_checkin_order is null before the event is live';
  assert public.my_checkin_order(current_setting('test.g_ended')::uuid) is null,
    'my_checkin_order is null after the event ends';

  begin
    insert into public.event_game_servers (event_id, url, label) values (v_live, 'https://roblox.com/games/9', 'Mine');
    raise exception 'FAIL: member added a server';
  exception when insufficient_privilege then null; end;
  update public.event_game_servers set url = 'https://roblox.com/games/9', is_full = false where event_id = v_live;
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'members cannot edit or un-full a server';
  delete from public.event_game_servers where event_id = v_live;
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'members cannot remove a server';
  begin
    perform public.reorder_game_servers(v_live, array[v_red]);
    raise exception 'FAIL: member reordered servers';
  exception when insufficient_privilege then null; end;
  assert (select position from public.event_game_servers where id = v_red) = 1, 'order unchanged by members';

  perform set_config('realtime.topic', 'game:' || v_live, true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) >= 4,
    'checked-in members receive (empty) game server changes';
  perform set_config('realtime.topic', 'game:' || current_setting('test.e1'), true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) = 0,
    'members cannot listen to game servers for events they are not checked in to';
  perform set_config('realtime.topic', 'game:not-a-uuid', true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) = 0,
    'malformed game topics are refused, not errors';
end $$;
reset role;

-- Officer b, checked in second: my_checkin_order counts everyone before them.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert public.my_checkin_order(current_setting('test.g_live')::uuid) = 2, 'my_checkin_order: second in is 2';
end $$;
reset role;

-- Member who is NOT checked in: nothing.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert not exists (select 1 from public.event_game_servers), 'members who are not checked in cannot read servers';
  perform set_config('realtime.topic', 'game:' || current_setting('test.g_live'), true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) = 0,
    'members who are not checked in cannot listen for game server changes';
  assert public.my_checkin_order(current_setting('test.g_live')::uuid) is null,
    'my_checkin_order is null for members who are not checked in';
  begin
    perform public.reorder_game_servers(current_setting('test.g_live')::uuid, array[]::uuid[]);
    raise exception 'FAIL: outsider reordered servers';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Anon: nothing.
select set_config('request.jwt.claims', '', true);
set local role anon;
do $$ begin
  begin
    perform 1 from public.event_game_servers;
    raise exception 'FAIL: anon read servers';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.event_game_servers (event_id, url, label) values (current_setting('test.g_live')::uuid, 'https://roblox.com/games/9', 'x');
    raise exception 'FAIL: anon added a server';
  exception when insufficient_privilege then null; end;
  begin
    perform public.my_checkin_order(current_setting('test.g_live')::uuid);
    raise exception 'FAIL: anon called my_checkin_order';
  exception when insufficient_privilege then null; end;
  begin
    perform public.reorder_game_servers(current_setting('test.g_live')::uuid, array[]::uuid[]);
    raise exception 'FAIL: anon called reorder_game_servers';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-------------------------------------------------------------------------------
-- Announcements: anyone reads the active one; only officers write.
-------------------------------------------------------------------------------

-- Officer (b): publish, bad input rejected, only one at a time.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select private.is_officer()), 'announcement tests expect b to be an officer here';
  insert into public.announcements (message, link, style) values ('Game night moved to BBB 1670', '/events', 'urgent');

  begin
    insert into public.announcements (message) values ('A second one');
    raise exception 'FAIL: two announcements at once';
  exception when unique_violation then null; end;

  begin
    update public.announcements set message = repeat('x', 141);
    raise exception 'FAIL: 141-character message accepted';
  exception when check_violation then null; end;
  begin
    update public.announcements set message = '';
    raise exception 'FAIL: empty message accepted';
  exception when check_violation then null; end;
  begin
    update public.announcements set style = 'party';
    raise exception 'FAIL: unknown style accepted';
  exception when check_violation then null; end;

  -- Links: our own paths, https roblox.com / umich.edu (and subdomains) only.
  update public.announcements set link = '/';
  update public.announcements set link = '/events/abc?x=1';
  update public.announcements set link = 'https://www.roblox.com/games/1';
  update public.announcements set link = 'https://umich.edu';
  update public.announcements set link = 'https://campusinfo.umich.edu/maps';
  declare bad text;
  begin
    foreach bad in array array[
      '//evil.example/x', '/\evil.example', 'https://evil.example/', 'http://www.roblox.com/',
      'https://roblox.com.evil.example/', 'https://evilumich.edu/', 'javascript:alert(1)',
      'https://umich.edu@evil.example/', '/has space'
    ] loop
      begin
        update public.announcements set link = bad;
        raise exception 'FAIL: announcement link accepted: %', bad;
      exception when check_violation then null; end;
    end loop;
  end;
end $$;
reset role;
-- (Checked as the owner: created_by isn't readable through the API.)
do $$ begin
  assert (select created_by from public.announcements) = '00000000-0000-0000-0000-00000000000b',
    'created_by defaults to the officer';
end $$;

-- Member (c) and anon: read the active announcement, can't write.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000c","email":"newbie@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_rows int;
begin
  assert (select count(*) from public.announcements) = 1, 'members can read the active announcement';
  begin
    insert into public.announcements (message) values ('Hacked');
    raise exception 'FAIL: member published an announcement';
  exception when insufficient_privilege then null; end;
  update public.announcements set message = 'Hacked';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'members cannot edit the announcement';
  delete from public.announcements;
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'members cannot clear the announcement';
end $$;
reset role;

select set_config('request.jwt.claims', '', true);
set local role anon;
do $$
declare v_rows int;
begin
  assert (select message from public.announcements) = 'Game night moved to BBB 1670', 'anyone can read the active announcement';
  begin
    insert into public.announcements (message) values ('Hacked');
    raise exception 'FAIL: anon published an announcement';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.announcements;
    raise exception 'FAIL: anon cleared the announcement';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Past its hide-after time: gone for everyone but officers.
update public.announcements set hide_after = now() - interval '1 minute';
set local role anon;
do $$ begin
  assert (select count(*) from public.announcements) = 0, 'anon cannot see an expired announcement';
end $$;
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000c","email":"newbie@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.announcements) = 0, 'members cannot see an expired announcement';
end $$;
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_rows int;
begin
  assert (select count(*) from public.announcements) = 1, 'officers still see an expired announcement';
  delete from public.announcements;
  get diagnostics v_rows = row_count;
  assert v_rows = 1, 'officers can clear the announcement';
end $$;
reset role;

-------------------------------------------------------------------------------
-- RSVPs: members add/remove/read only their own (until the event ends);
-- officers read all; anon nothing.
-------------------------------------------------------------------------------

-- Member (c): RSVP for upcoming and live events, not ended ones or for others.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000c","email":"newbie@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_rows int;
begin
  assert not (select private.is_officer()), 'RSVP tests expect c to be a member';
  insert into public.event_rsvps (event_id) values (current_setting('test.g_future')::uuid);
  insert into public.event_rsvps (event_id) values (current_setting('test.g_live')::uuid);
  assert (select count(*) from public.event_rsvps) = 2, 'member reads their own RSVPs';
  assert (select user_id from public.event_rsvps where event_id = current_setting('test.g_future')::uuid)
    = '00000000-0000-0000-0000-00000000000c', 'user_id defaults to the member';

  begin
    insert into public.event_rsvps (event_id) values (current_setting('test.g_ended')::uuid);
    raise exception 'FAIL: RSVP to an ended event';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.event_rsvps (event_id, user_id)
      values (current_setting('test.g_future')::uuid, '00000000-0000-0000-0000-00000000000b');
    raise exception 'FAIL: RSVP on behalf of someone else';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.event_rsvps (event_id) values (current_setting('test.g_future')::uuid);
    raise exception 'FAIL: duplicate RSVP';
  exception when unique_violation then null; end;
  begin
    update public.event_rsvps set created_at = now() - interval '1 day';
    raise exception 'FAIL: member updated an RSVP';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Seed RSVPs the member can't create themselves: one by b, and one by c on the
-- ended event (from before it ended).
insert into public.event_rsvps (event_id, user_id) values
  (current_setting('test.g_future')::uuid, '00000000-0000-0000-0000-00000000000b'),
  (current_setting('test.g_ended')::uuid, '00000000-0000-0000-0000-00000000000c');

set local role authenticated;
do $$
declare v_rows int;
begin
  assert (select count(*) from public.event_rsvps) = 3, 'member sees only their own RSVPs (not b''s)';
  delete from public.event_rsvps where user_id = '00000000-0000-0000-0000-00000000000b';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'member cannot remove someone else''s RSVP';
  delete from public.event_rsvps where event_id = current_setting('test.g_ended')::uuid;
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'RSVPs are fixed once the event ends';
  delete from public.event_rsvps where event_id = current_setting('test.g_future')::uuid;
  get diagnostics v_rows = row_count;
  assert v_rows = 1, 'member removes their own RSVP';
end $$;
reset role;

-- Another member (a, not an officer here): sees none of c's or b's.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert not (select private.is_officer()), 'RSVP tests expect a to be a member here';
  assert (select count(*) from public.event_rsvps) = 0, 'members cannot see other members'' RSVPs';
end $$;
reset role;

-- Officer (b): reads every RSVP.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select private.is_officer()), 'RSVP tests expect b to be an officer';
  assert (select count(*) from public.event_rsvps) = 3, 'officers read all RSVPs';
end $$;
reset role;

-- Anon: nothing.
select set_config('request.jwt.claims', '', true);
set local role anon;
do $$ begin
  begin
    perform count(*) from public.event_rsvps;
    raise exception 'FAIL: anon read RSVPs';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.event_rsvps (event_id, user_id)
      values (current_setting('test.g_future')::uuid, '00000000-0000-0000-0000-00000000000c');
    raise exception 'FAIL: anon RSVPed';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-------------------------------------------------------------------------------
-- Name (locked, from Google) and nickname (member's own; officers can clear)
-------------------------------------------------------------------------------
-- Known roles for this section: a is the only officer (and owner); b and c are members.
update public.profiles set is_officer = true, is_owner = true where id = '00000000-0000-0000-0000-00000000000a';
update public.profiles set is_owner = false where id::text like '00000000-0000-0000-0000-00000000000%'
   and id <> '00000000-0000-0000-0000-00000000000a';
update public.profiles set is_officer = (id = '00000000-0000-0000-0000-00000000000a')
 where id::text like '00000000-0000-0000-0000-00000000000%';
update public.profiles set nickname = null where id::text like '00000000-0000-0000-0000-00000000000%';

-- Member c: sets their own nickname; can't edit their name or anyone else's nickname.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000c","email":"newbie@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_rows int;
begin
  update public.profiles set nickname = 'Nor' where id = auth.uid();
  assert (select nickname from public.profiles where id = auth.uid()) = 'Nor',
    'members can set and read their own nickname';
  update public.profiles set nickname = 'Zoë O''Neil-Smith (Z)!' where id = auth.uid();
  assert (select nickname from public.profiles where id = auth.uid()) = 'Zoë O''Neil-Smith (Z)!',
    'nicknames allow accented letters and basic punctuation';
  update public.profiles set nickname = null where id = auth.uid();
  assert (select nickname from public.profiles where id = auth.uid()) is null,
    'members can clear their own nickname';

  -- Ignored rather than refused, so the older site version keeps saving.
  update public.profiles set full_name = 'Someone Else', roblox_username = 'Nora_Builds2' where id = auth.uid();
  assert (select full_name from public.profiles where id = auth.uid()) = 'Nora Newbie',
    'members cannot change their own name';
  assert (select roblox_username from public.profiles where id = auth.uid()) = 'Nora_Builds2',
    'the rest of a save that includes full_name still goes through';

  update public.profiles set nickname = 'Hacked' where id = '00000000-0000-0000-0000-00000000000b';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'members cannot set someone else''s nickname';

  begin
    update public.profiles set nickname = '' where id = auth.uid();
    raise exception 'FAIL: empty nickname accepted';
  exception when check_violation then null; end;
  begin
    update public.profiles set nickname = repeat('a', 31) where id = auth.uid();
    raise exception 'FAIL: 31-character nickname accepted';
  exception when check_violation then null; end;
  begin
    update public.profiles set nickname = ' Nora' where id = auth.uid();
    raise exception 'FAIL: untrimmed nickname accepted';
  exception when check_violation then null; end;
  begin
    update public.profiles set nickname = '<script>' where id = auth.uid();
    raise exception 'FAIL: nickname with < > accepted';
  exception when check_violation then null; end;
  begin
    update public.profiles set nickname = '...' where id = auth.uid();
    raise exception 'FAIL: punctuation-only nickname accepted';
  exception when check_violation then null; end;

  begin
    perform public.clear_nickname('00000000-0000-0000-0000-00000000000b');
    raise exception 'FAIL: member cleared a nickname';
  exception when insufficient_privilege then null; end;

  update public.profiles set nickname = 'Nora B' where id = auth.uid();
end $$;
reset role;

-- [regression:name-from-google] L4: the name comes only from the Google identity.
-- Member c rewrites their own user metadata, as supabase.auth.updateUser({ data })
-- does (Supabase Auth runs it as supabase_auth_admin): the name doesn't change.
set local role supabase_auth_admin;
update auth.users set raw_user_meta_data = raw_user_meta_data || '{"full_name":"Olivia Officer","name":"Olivia Officer"}'
 where id = '00000000-0000-0000-0000-00000000000c';
reset role;
update auth.users set raw_user_meta_data = '{"full_name":"Spoofed Name"}'
 where id = '00000000-0000-0000-0000-00000000000b';
do $$ begin
  assert (select full_name from public.profiles where id = '00000000-0000-0000-0000-00000000000c') = 'Nora Newbie',
    'updateUser-style metadata changes don''t change the name';
  assert (select full_name from public.profiles where id = '00000000-0000-0000-0000-00000000000b') = 'Max Member',
    'no change to user metadata changes the name';
end $$;

-- A new account takes its name from the Google identity, not from the metadata
-- it was created with.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000c1', 'spoofer@umich.edu', '{"full_name":"Olivia Officer"}');
do $$ begin
  assert (select full_name from public.profiles where id = '00000000-0000-0000-0000-0000000000c1') = '',
    'a new profile has no name until its Google identity arrives';
end $$;
insert into auth.identities (user_id, provider, provider_id, identity_data) values
  ('00000000-0000-0000-0000-0000000000c1', 'google', 'g-c1', '{"email":"Spoofer@umich.edu","full_name":"Sam Spoofer"}');
-- Another sign-in method, or a Google account of another email, never sets it.
insert into auth.identities (user_id, provider, provider_id, identity_data) values
  ('00000000-0000-0000-0000-0000000000c1', 'email', 'e-c1', '{"email":"spoofer@umich.edu","full_name":"Olivia Officer"}'),
  ('00000000-0000-0000-0000-0000000000c1', 'google', 'g-c1-other', '{"email":"someone@gmail.com","full_name":"Olivia Officer"}');
do $$ begin
  assert (select full_name from public.profiles where id = '00000000-0000-0000-0000-0000000000c1') = 'Sam Spoofer',
    'the name comes from the Google identity of the account''s own email only';
end $$;
delete from auth.users where id = '00000000-0000-0000-0000-0000000000c1';

-- Name syncs from Google on sign-in (Supabase Auth rewrites identity_data);
-- non-empty names only.
update auth.identities set identity_data = identity_data || '{"full_name":"Nora Newbie-Google"}'
 where user_id = '00000000-0000-0000-0000-00000000000c' and provider = 'google';
update auth.identities set identity_data = identity_data || '{"full_name":"","name":""}'
 where user_id = '00000000-0000-0000-0000-00000000000b' and provider = 'google';
do $$ begin
  assert (select full_name from public.profiles where id = '00000000-0000-0000-0000-00000000000c') = 'Nora Newbie-Google',
    'name is refreshed from Google on sign-in';
  assert (select full_name from public.profiles where id = '00000000-0000-0000-0000-00000000000b') = 'Max Member',
    'an empty name from Google doesn''t wipe the saved name';
  assert not exists (select 1 from pg_trigger t where t.tgrelid = 'auth.users'::regclass and t.tgname = 'on_auth_user_updated_sync_name'),
    'nothing syncs the name from user metadata';
end $$;
-- [/regression]

-- Officer a: reads nicknames (table and members view); clears one; can't set one.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_rows int;
begin
  assert (select nickname from public.profiles where id = '00000000-0000-0000-0000-00000000000c') = 'Nora B',
    'officers can read members'' nicknames';
  assert (select nickname from public.member_attendance where id = '00000000-0000-0000-0000-00000000000c') = 'Nora B',
    'officers see nicknames in the members view';

  update public.profiles set nickname = 'Officer Pick' where id = '00000000-0000-0000-0000-00000000000c';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'officers cannot set a member''s nickname';

  perform public.clear_nickname('00000000-0000-0000-0000-00000000000c');
  assert (select nickname from public.profiles where id = '00000000-0000-0000-0000-00000000000c') is null,
    'officers can clear a member''s nickname';

  begin
    perform public.clear_nickname('00000000-0000-0000-0000-0000000000ff');
    raise exception 'FAIL: cleared a nickname for a missing member';
  exception when no_data_found then null; end;
end $$;
reset role;

-- Member b reading: nobody else's nickname. Anon: nothing.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.profiles where id <> auth.uid() and nickname is not null) = 0,
    'members cannot read other members'' nicknames';
end $$;
reset role;

select set_config('request.jwt.claims', '', true);
set local role anon;
do $$ begin
  begin
    perform nickname from public.profiles;
    raise exception 'FAIL: anon read nicknames';
  exception when insufficient_privilege then null; end;
  begin
    perform public.clear_nickname('00000000-0000-0000-0000-00000000000c');
    raise exception 'FAIL: anon cleared a nickname';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-------------------------------------------------------------------------------
-- created_by is not public (events: hidden from anon; announcements: hidden from all)
-------------------------------------------------------------------------------
select set_config('request.jwt.claims', '', true);
set local role anon;
do $$ begin
  assert (select count(*) from public.events where id::text = current_setting('test.e1')) = 1,
    'anon still reads public event columns';
  perform id, title, description, location, starts_at, ends_at, category, capacity,
          flyer_path, flyer_width, flyer_height, cover_path, cover_width, cover_height, updated_at
     from public.events;
  begin
    perform created_by from public.events;
    raise exception 'FAIL: anon read events.created_by';
  exception when insufficient_privilege then null; end;
  begin
    perform created_by from public.announcements;
    raise exception 'FAIL: anon read announcements.created_by';
  exception when insufficient_privilege then null; end;
  perform id, message, link, style, hide_after from public.announcements;
end $$;
reset role;

-- Officers keep the computed check-in column (a whole-row reference to events).
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform e.checkin_is_open from public.events e;
  begin
    perform created_by from public.announcements;
    raise exception 'FAIL: signed-in user read announcements.created_by';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-------------------------------------------------------------------------------
-- Officer analytics: officers only, aggregates only, exact numbers
-------------------------------------------------------------------------------
-- Known data in January 2001 (nothing else exists that early). As the table
-- owner, so check-in times can be set exactly.
reset role;
do $$
declare v_a uuid; v_b uuid;
begin
  insert into public.events (title, starts_at, ends_at, category)
  values ('Analytics A', '2001-01-10 18:00-05', '2001-01-10 20:00-05', 'game_night') returning id into v_a;
  insert into public.events (title, starts_at, ends_at, category)
  values ('Analytics B', '2001-01-20 18:00-05', '2001-01-20 20:00-05', 'workshop') returning id into v_b;
  perform set_config('test.an_a', v_a::text, true);
  -- Member b: both events (first time at A). Newbie c: only B (first time). Officer a: B only.
  insert into public.attendance (event_id, user_id, checked_in_at) values
    (v_a, '00000000-0000-0000-0000-00000000000b', '2001-01-10 18:05-05'),
    (v_b, '00000000-0000-0000-0000-00000000000b', '2001-01-20 17:55-05'),
    (v_b, '00000000-0000-0000-0000-00000000000c', '2001-01-20 18:12-05'),
    (v_b, '00000000-0000-0000-0000-00000000000a', '2001-01-20 18:45-05');
  -- RSVPs for B: b came, a came, and nobody else; A: none.
  insert into public.event_rsvps (event_id, user_id) values
    (v_b, '00000000-0000-0000-0000-00000000000b'),
    (v_b, '00000000-0000-0000-0000-00000000000a');
end $$;

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare r jsonb; ev jsonb;
begin
  r := public.officer_analytics('2001-01-01 00:00-05', '2001-02-01 00:00-05');
  assert jsonb_array_length(r->'events') = 2, 'analytics: two events in January 2001';
  ev := r->'events'->0;
  assert ev->>'title' = 'Analytics A' and (ev->>'checkins')::int = 1 and (ev->>'first_timers')::int = 1
     and (ev->>'rsvps')::int = 0, 'analytics: event A numbers';
  ev := r->'events'->1;
  assert (ev->>'checkins')::int = 3 and (ev->>'first_timers')::int = 2 and (ev->>'rsvps')::int = 2
     and (ev->>'rsvps_showed')::int = 2, 'analytics: event B numbers (b is returning)';
  assert not (ev ? 'user_id') and not (r::text like '%00000000-0000-0000-0000-00000000000b%'),
    'analytics never returns who checked in';
  assert r->'by_category' = '[{"category":"workshop","checkins":3},{"category":"game_night","checkins":1}]'::jsonb,
    'analytics: check-ins by category';
  assert (r->'returning'->>'attendees')::int = 3 and (r->'returning'->>'two_plus')::int = 1,
    'analytics: 1 of 3 people came to 2+ events';
  assert (r->'timing'->>'before_start')::int = 1 and (r->'timing'->>'min_0_10')::int = 1
     and (r->'timing'->>'min_10_20')::int = 1 and (r->'timing'->>'min_30_60')::int = 1
     and (r->'timing'->>'median')::int = 9, 'analytics: check-in timing';
  assert (r->'prev'->>'events')::int = 0 and (r->'prev'->>'checkins')::int = 0,
    'analytics: the previous period (December 2000) is empty';
  assert jsonb_array_length(r->'growth') = 1 and r->'growth'->0->>'month' = '2001-01'
     and (r->'growth'->0->>'new_members')::int = 0, 'analytics: one month, no members joined in 2001';
  assert (r->>'members_total')::int = 0, 'analytics: no members existed yet in 2001';
  r := public.officer_analytics(null, null);
  assert r->'prev' = 'null'::jsonb, 'analytics: all time has no previous period';
  assert (r->>'members_total')::int = (select count(*) from public.profiles), 'analytics: all-time member total';
  begin
    perform public.officer_analytics('2001-02-01', '2001-01-01');
    raise exception 'FAIL: analytics accepted a backwards range';
  exception when invalid_parameter_value then null; end;
end $$;
reset role;

-- A member can't call it.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000c","email":"newbie@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert not (select is_officer from public.profiles where id = auth.uid()), 'newbie is not an officer';
  begin
    perform public.officer_analytics(null, null);
    raise exception 'FAIL: member read analytics';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Signed-out visitors can't call it.
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
do $$ begin
  begin
    perform public.officer_analytics(null, null);
    raise exception 'FAIL: anon read analytics';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-------------------------------------------------------------------------------
-- Site content (links, FAQ, what we do, featured panel)
-------------------------------------------------------------------------------
-- Officer a, member c (set here so earlier sections can't change it).
update public.profiles set is_officer = true where id = '00000000-0000-0000-0000-00000000000a';

-- Seeded with the site's content; nobody has edited it yet.
do $$ begin
  assert (select count(*) from public.community_links where visible) >= 1, 'site content: links are seeded';
  assert (select count(*) from public.join_what_we_do) = 4, 'site content: four what-we-do cards';
  assert (select count(*) from public.featured_panel) = 1, 'site content: one featured panel row';
end $$;

-- Signed-out visitors: read shown content; can't write, save or see who edited.
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
do $$ begin
  perform label, url, blurb, visible from public.community_links;
  perform question, answer from public.join_faq;
  perform key, title, body from public.join_what_we_do;
  perform enabled, title, body, link_text, link_href from public.featured_panel;
  begin
    perform 1 from public.site_content_edits;
    raise exception 'FAIL: anon read site_content_edits';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.community_links (position, label, url) values (99, 'Hacked', 'https://evil.example');
    raise exception 'FAIL: anon added a link';
  exception when insufficient_privilege then null; end;
  begin
    update public.featured_panel set title = 'Hacked';
    raise exception 'FAIL: anon edited the featured panel';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_community_links(null, '[]');
    raise exception 'FAIL: anon saved links';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_join_content(null, '[]', '[]');
    raise exception 'FAIL: anon saved the FAQ';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_featured_panel(null, false, 'Hacked', 'Hacked', null, null);
    raise exception 'FAIL: anon saved the featured panel';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- A member: reads shown content; can't write, save or see who edited.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000c","email":"newbie@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_rows int; v_links int := (select count(*) from public.community_links);
begin
  assert not (select is_officer from public.profiles where id = auth.uid()), 'site content: c is a member';
  assert (select count(*) from public.site_content_edits) = 0, 'members cannot read who edited site content';
  begin
    insert into public.community_links (position, label, url) values (99, 'Hacked', 'https://evil.example');
    raise exception 'FAIL: member added a link';
  exception when insufficient_privilege then null; end;
  delete from public.community_links;
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'members cannot remove links';
  delete from public.join_faq;
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'members cannot remove FAQ questions';
  update public.join_what_we_do set title = 'Hacked';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'members cannot edit what we do';
  update public.featured_panel set title = 'Hacked';
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'members cannot edit the featured panel';
  begin
    update public.community_links set url = 'https://evil.example';
    raise exception 'FAIL: member updated a link';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_community_links(null, '[]');
    raise exception 'FAIL: member saved links';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_join_content(null, '[]', '[]');
    raise exception 'FAIL: member saved the FAQ';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_featured_panel(null, false, 'Hacked', 'Hacked', null, null);
    raise exception 'FAIL: member saved the featured panel';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.site_content_edits (section, updated_by) values ('links', auth.uid());
    raise exception 'FAIL: member wrote an edit record';
  exception when insufficient_privilege then null; end;
  assert (select count(*) from public.community_links) = v_links, 'members changed no links';
end $$;
reset role;

-- Officer: saves each section; who and when is recorded by the database.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_at timestamptz; v_bad text;
begin
  assert (select private.is_officer()), 'site content: a is an officer';
  assert (select count(*) from public.site_content_edits) = 0, 'site content: no edits yet';

  v_at := public.save_community_links(null, '[
    {"label":"Discord","url":"https://discord.gg/abc","blurb":"Chat","visible":true},
    {"label":"Secret","url":"https://example.com/s","blurb":"","visible":false},
    {"label":"Instagram","url":"https://www.instagram.com/x","blurb":"Photos","visible":true}
  ]');
  assert v_at is not null, 'saving links returns the edit time';
  assert (select array_agg(label order by position) from public.community_links) = array['Discord', 'Secret', 'Instagram'],
    'links saved in order';
  assert (select updated_by from public.site_content_edits where section = 'links') = auth.uid(),
    'the edit records the officer';
  assert (select updated_at from public.site_content_edits where section = 'links') = v_at, 'the edit records the time';

  -- Saving from a stale page is refused instead of overwriting.
  begin
    perform public.save_community_links(null, '[]');
    raise exception 'FAIL: stale links save overwrote newer changes';
  exception when serialization_failure then null; end;
  begin
    perform public.save_community_links(v_at - interval '1 second', '[]');
    raise exception 'FAIL: stale links save overwrote newer changes';
  exception when serialization_failure then null; end;
  assert (select count(*) from public.community_links) = 3, 'a refused save changes nothing';

  -- Links: https only.
  foreach v_bad in array array[
    'http://example.com', 'javascript:alert(1)', 'mailto:a@b.com', 'https://', 'https://localhost',
    '//example.com', 'https://EXAMPLE.com', 'https://example.com/a b', 'https://example.com/"><script>',
    'https://user:pw@example.com', 'https://example.com:8443'
  ] loop
    begin
      perform public.save_community_links(v_at, jsonb_build_array(jsonb_build_object('label', 'X', 'url', v_bad)));
      raise exception 'FAIL: link URL accepted: %', v_bad;
    exception when check_violation then null; end;
  end loop;
  begin
    perform public.save_community_links(v_at, '[{"label":"<b>Hi</b>","url":"https://example.com"}]');
    raise exception 'FAIL: HTML label accepted';
  exception when check_violation then null; end;
  begin
    perform public.save_community_links(v_at, '[{"label":"","url":"https://example.com"}]');
    raise exception 'FAIL: empty label accepted';
  exception when check_violation then null; end;
  begin
    perform public.save_community_links(v_at, (select jsonb_agg(jsonb_build_object('label', 'L' || i, 'url', 'https://example.com'))
                                                  from generate_series(1, 13) i));
    raise exception 'FAIL: 13 links accepted';
  exception when invalid_parameter_value then null; end;

  -- FAQ and what we do.
  v_at := public.save_join_content(null,
    '[{"question":"Cost?","answer":"Free."},{"question":"Who?","answer":"Any U-M student."}]',
    '[{"key":"game_night","title":"Nights","body":"Play."},{"key":"social","title":"Hang","body":"Meet."},
      {"key":"game_jam","title":"Jams","body":"Build."},{"key":"workshop","title":"Learn","body":"Script."}]');
  assert (select array_agg(question order by position) from public.join_faq) = array['Cost?', 'Who?'], 'FAQ saved in order';
  assert (select title from public.join_what_we_do where key = 'workshop') = 'Learn', 'what we do saved';
  assert (select updated_by from public.site_content_edits where section = 'join') = auth.uid(), 'join edit records the officer';
  begin
    perform public.save_join_content(v_at, '[{"question":"<script>x</script>","answer":"a"}]',
      (select jsonb_agg(jsonb_build_object('key', key, 'title', title, 'body', body)) from public.join_what_we_do));
    raise exception 'FAIL: HTML question accepted';
  exception when check_violation then null; end;
  begin
    perform public.save_join_content(v_at, '[]', '[{"key":"game_night","title":"a","body":"b"}]');
    raise exception 'FAIL: save without all four cards accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.save_join_content(v_at, '[]',
      '[{"key":"game_night","title":"a","body":"b"},{"key":"game_night","title":"a","body":"b"},
        {"key":"rave","title":"a","body":"b"},{"key":"workshop","title":"a","body":"b"}]');
    raise exception 'FAIL: duplicate/unknown card keys accepted';
  exception when invalid_parameter_value then null; end;
  begin
    insert into public.join_what_we_do (key, position, title, body) values ('rave', 9, 'x', 'y');
    raise exception 'FAIL: officer added a what-we-do card';
  exception when insufficient_privilege then null; end;

  -- Featured panel: site path or https link, both link fields or neither.
  v_at := public.save_featured_panel(null, false, 'Jam', 'Teams built games.', 'Join', '/join');
  assert (select not enabled and link_href = '/join' from public.featured_panel), 'featured panel saved';
  assert (select updated_by from public.site_content_edits where section = 'featured') = auth.uid(), 'featured edit records the officer';
  v_at := public.save_featured_panel(v_at, true, 'Jam', 'Teams built games.', null, null);
  v_at := public.save_featured_panel(v_at, true, 'Jam', 'Teams built games.', 'Play', 'https://www.roblox.com/games/1');
  foreach v_bad in array array[
    '//evil.com', '/\evil.com', '/..//evil.com', '/%2e%2e//evil.com', '/a/./b', 'javascript:alert(1)',
    'http://example.com', 'join', '/a b'
  ] loop
    begin
      perform public.save_featured_panel(v_at, true, 'Jam', 'Body', 'Go', v_bad);
      raise exception 'FAIL: featured link accepted: %', v_bad;
    exception when check_violation then null; end;
  end loop;
  begin
    perform public.save_featured_panel(v_at, true, 'Jam', 'Body', 'Go', null);
    raise exception 'FAIL: link text without a link accepted';
  exception when check_violation then null; end;
  begin
    perform public.save_featured_panel(v_at, true, '', 'Body', null, null);
    raise exception 'FAIL: empty featured title accepted';
  exception when check_violation then null; end;

  -- Edit records can't be forged, even by officers.
  begin
    update public.site_content_edits set updated_by = null;
    raise exception 'FAIL: officer rewrote an edit record';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Hidden links are for officers only.
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
do $$ begin
  assert (select array_agg(label order by position) from public.community_links) = array['Discord', 'Instagram'],
    'anon sees only shown links';
end $$;
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000c","email":"newbie@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.community_links where label = 'Secret') = 0, 'members cannot see hidden links';
  assert (select title from public.join_what_we_do where key = 'workshop') = 'Learn', 'members read what we do';
end $$;
reset role;

-------------------------------------------------------------------------------
-- Push notifications: each member's own devices only
-------------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_key text := 'B' || repeat('A', 86); v_auth text := repeat('C', 22);
begin
  perform public.save_push_subscription('https://fcm.googleapis.com/fcm/send/member-1', v_key, v_auth, true, false);
  assert (select count(*) from public.push_subscriptions) = 1, 'member saves their device';
  assert (select user_id from public.push_subscriptions) = auth.uid(), 'the device is theirs';
  assert (select not game_links and event_reminders from public.push_subscriptions), 'settings saved';

  -- Rotated by the browser: the old one goes, its settings carry over.
  perform public.save_push_subscription('https://fcm.googleapis.com/fcm/send/member-2', v_key, v_auth, null, null,
                                        'https://fcm.googleapis.com/fcm/send/member-1');
  assert (select array_agg(endpoint) from public.push_subscriptions) = array['https://fcm.googleapis.com/fcm/send/member-2'],
    'rotated subscription replaces the old one';
  assert (select not game_links and event_reminders from public.push_subscriptions), 'settings carried over';

  update public.push_subscriptions set game_links = true;
  assert (select game_links from public.push_subscriptions), 'member changes their settings';

  begin
    insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
    values (auth.uid(), 'https://fcm.googleapis.com/fcm/send/direct', v_key, v_auth);
    raise exception 'FAIL: direct insert into push_subscriptions';
  exception when insufficient_privilege then null; end;
  begin
    update public.push_subscriptions set user_id = '00000000-0000-0000-0000-00000000000c';
    raise exception 'FAIL: member moved a device to someone else';
  exception when insufficient_privilege then null; end;
  begin
    update public.push_subscriptions set endpoint = 'https://evil.example/x';
    raise exception 'FAIL: member rewrote a device endpoint';
  exception when insufficient_privilege then null; end;
  foreach v_auth in array array['http://evil.example/x', 'ftp://x/y', 'https://', 'javascript:alert(1)'] loop
    begin
      perform public.save_push_subscription(v_auth, v_key, repeat('C', 22));
      raise exception 'FAIL: push endpoint accepted: %', v_auth;
    exception when check_violation then null; end;
  end loop;
  begin
    perform public.save_push_subscription('https://fcm.googleapis.com/fcm/send/bad-key', 'short', repeat('C', 22));
    raise exception 'FAIL: bad push key accepted';
  exception when check_violation then null; end;
  begin
    perform * from public.event_reminders_sent;
    raise exception 'FAIL: member read the reminder log';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Another member: can't see, change or remove it, and can't take it over
-- except by turning notifications on with that very device.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000c","email":"newbie@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.push_subscriptions) = 0, 'members cannot see others'' devices';
  update public.push_subscriptions set game_links = false;
  delete from public.push_subscriptions;
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.push_subscriptions where game_links) = 1, 'others cannot change or delete a device';
end $$;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
do $$ begin
  begin
    perform * from public.push_subscriptions;
    raise exception 'FAIL: anon read push_subscriptions';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_push_subscription('https://fcm.googleapis.com/fcm/send/anon', 'B' || repeat('A', 86), repeat('C', 22));
    raise exception 'FAIL: anon saved a device';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-------------------------------------------------------------------------------
-- About page: anyone reads the story and timeline, only officers save.
-- (The founders live in code now; their table is gone.)
-------------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_at timestamptz; v_bad text;
begin
  assert (select array_agg(date_label || ' ' || title) from public.about_timeline) = array['Oct 2025 Roblox at UM founded'],
    'timeline is seeded';
  assert (select body like 'Roblox at UM started in October 2025%' from public.about_story), 'story placeholder is seeded';
  assert to_regclass('public.about_people') is null, 'the founders table is gone';
  assert to_regprocedure('public.save_about_page(timestamptz, text, jsonb, jsonb)') is null, 'the old save (with people) is gone';
  v_at := public.save_about_page(null, 'Our story.',
    '[{"date_label":"Oct 2025","title":"Founded","body":""},{"date_label":"Jan 2026","title":"First jam"}]');
  assert (select body from public.about_story) = 'Our story.', 'story saved';
  assert (select array_agg(title order by position) from public.about_timeline) = array['Founded', 'First jam'], 'timeline saved in order';
  assert (select updated_by from public.site_content_edits where section = 'about') = auth.uid(), 'about edit records the officer';

  begin
    perform public.save_about_page(null, 'Stale.', '[]');
    raise exception 'FAIL: stale about save overwrote a newer one';
  exception when serialization_failure then null; end;

  foreach v_bad in array array['<b>hi</b>', '', ' padded ', repeat('x', 1201)] loop
    begin
      perform public.save_about_page(v_at, v_bad, '[]');
      raise exception 'FAIL: story accepted: %', left(v_bad, 20);
    exception when check_violation then null; end;
  end loop;
  begin
    perform public.save_about_page(v_at, 'Ok.', '[{"date_label":"x","title":"<script>"}]');
    raise exception 'FAIL: html in timeline accepted';
  exception when check_violation then null; end;
  begin
    perform public.save_about_page(v_at, 'Ok.', '{"not":"an array"}');
    raise exception 'FAIL: timeline that is not a list accepted';
  exception when invalid_parameter_value then null; end;
end $$;
reset role;

select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
do $$ begin
  assert (select body from public.about_story) = 'Our story.', 'anon reads the story';
  assert (select count(*) from public.about_timeline) = 2, 'anon reads the timeline';
  begin
    perform public.save_about_page(null, 'x', '[]');
    raise exception 'FAIL: anon saved the about page';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  begin
    perform public.save_about_page((select updated_at from public.site_content_edits where section = 'about'), 'Hacked.', '[]');
    raise exception 'FAIL: member saved the about page';
  exception when insufficient_privilege then null; end;
  update public.about_story set body = 'Hacked.';
  delete from public.about_timeline;
end $$;
reset role;
do $$ begin
  assert (select body from public.about_story) = 'Our story.', 'members cannot change the story';
  assert (select count(*) from public.about_timeline) = 2, 'members cannot delete milestones';
end $$;

-------------------------------------------------------------------------------
-- Security audit 2 hardening (20261211000000_db_hardening). Each block is
-- self-contained (its own users), so it can also run on its own.
-------------------------------------------------------------------------------
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000e1', 'pusher@umich.edu', '{"full_name":"Pat Pusher"}'),
  ('00000000-0000-0000-0000-0000000000e2', 'looker@umich.edu', '{"full_name":"Lou Looker"}'),
  ('00000000-0000-0000-0000-0000000000e3', 'looker2@umich.edu', '{"full_name":"Lee Looker"}'),
  ('00000000-0000-0000-0000-0000000000e4', 'poster@umich.edu', '{"full_name":"Pia Poster"}');
insert into auth.identities (user_id, provider, provider_id, identity_data)
select u.id, 'google', u.id::text, u.raw_user_meta_data || jsonb_build_object('email', u.email)
  from auth.users u where not exists (select 1 from auth.identities i where i.user_id = u.id);
update public.profiles set is_officer = true where id = '00000000-0000-0000-0000-0000000000e4';

-- [regression:push-cap] M1: at most 10 devices per member; the oldest go, never the one just saved.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e1","email":"pusher@umich.edu","role":"authenticated"}', true);
do $$
declare v_key text := 'B' || repeat('A', 86); v_auth text := repeat('C', 22); i int;
begin
  for i in 1..12 loop
    perform public.save_push_subscription('https://fcm.googleapis.com/fcm/send/cap-' || i, v_key, v_auth, true, true);
    -- Saved i minutes apart (now() is fixed inside a transaction).
    update public.push_subscriptions set updated_at = now() - make_interval(mins => 100 - i)
     where endpoint = 'https://fcm.googleapis.com/fcm/send/cap-' || i;
  end loop;
  assert (select count(*) from public.push_subscriptions where user_id = auth.uid()) = 10,
    'FAIL push-cap: a member keeps at most 10 devices';
  assert not exists (select 1 from public.push_subscriptions where endpoint in
    ('https://fcm.googleapis.com/fcm/send/cap-1', 'https://fcm.googleapis.com/fcm/send/cap-2')),
    'FAIL push-cap: the two oldest devices are the ones dropped';
  -- Re-saving the oldest kept device makes it the newest; a new one then drops cap-4, not cap-3.
  perform public.save_push_subscription('https://fcm.googleapis.com/fcm/send/cap-3', v_key, v_auth, true, true);
  perform public.save_push_subscription('https://fcm.googleapis.com/fcm/send/cap-13', v_key, v_auth, true, true);
  assert (select count(*) from public.push_subscriptions where user_id = auth.uid()) = 10, 'FAIL push-cap: still 10';
  assert exists (select 1 from public.push_subscriptions where endpoint = 'https://fcm.googleapis.com/fcm/send/cap-13'),
    'FAIL push-cap: the device just saved is kept';
  assert exists (select 1 from public.push_subscriptions where endpoint = 'https://fcm.googleapis.com/fcm/send/cap-3'),
    'FAIL push-cap: a re-saved device counts as new';
  assert not exists (select 1 from public.push_subscriptions where endpoint = 'https://fcm.googleapis.com/fcm/send/cap-4'),
    'FAIL push-cap: the oldest remaining device went';
end $$;
-- [/regression]

-- [regression:push-hosts] Low 3: only the push services the sender uses; no localhost, ports or look-alikes.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e1","email":"pusher@umich.edu","role":"authenticated"}', true);
do $$
declare v_key text := 'B' || repeat('A', 86); v_auth text := repeat('C', 22); v_ep text;
begin
  foreach v_ep in array array[
    'http://127.0.0.1:3298/push/1', 'http://localhost/push/1', 'https://localhost/push/1', 'https://127.0.0.1/x',
    'https://169.254.169.254/latest/meta-data/x', 'https://10.0.0.1/x', 'https://evil.example/x',
    'https://fcm.googleapis.com.evil.com/x', 'https://fcm.googleapis.com:8443/x', 'https://user@fcm.googleapis.com/x',
    'https://evil.com/fcm.googleapis.com/x', 'https://a.b.notify.windows.com/x', 'https://FCM.GOOGLEAPIS.COM/x'
  ] loop
    begin
      perform public.save_push_subscription(v_ep, v_key, v_auth, true, true);
      raise exception 'FAIL push-hosts: endpoint accepted: %', v_ep;
    exception when check_violation then null; end;
  end loop;
  foreach v_ep in array array[
    'https://fcm.googleapis.com/fcm/send/ok', 'https://updates.push.services.mozilla.com/wpush/v2/ok',
    'https://web.push.apple.com/ok', 'https://wns2-bn3p.notify.windows.com/w/?token=ok'
  ] loop
    perform public.save_push_subscription(v_ep, v_key, v_auth, true, true);
  end loop;
end $$;
-- [/regression]

-- [regression:checkin-lock] Low 2: check_in takes a per-member lock before counting wrong guesses.
-- (The parallel burst itself is tested against the real API in e2e/checkin.spec.ts.)
do $$
declare v_def text := pg_get_functiondef('public.check_in(text)'::regprocedure);
begin
  assert v_def ~ 'pg_advisory_xact_lock\(hashtextextended\(''check_in:''', 'FAIL checkin-lock: check_in takes a per-member lock';
  assert position('pg_advisory_xact_lock' in v_def) < position('from private.checkin_failures' in v_def),
    'FAIL checkin-lock: the lock comes before the failures are counted';
end $$;
-- [/regression]

-- [regression:announcement-dots] Low 6: announcement links can't use "." or ".." segments (same rule as the featured panel).
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e4","email":"poster@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_link text;
begin
  foreach v_link in array array['/..//evil.com', '/%2e%2e//evil.com', '/%2E%2e/%2fevil.com', '/./x', '/a/../b', '/x/.', '/..?x', '/.#y'] loop
    begin
      insert into public.announcements (message, link) values ('x', v_link);
      raise exception 'FAIL announcement-dots: link accepted: %', v_link;
    exception when check_violation then null; end;
  end loop;
  foreach v_link in array array['/events', '/join?src=flyer-1', '/events/x.y', '/a..b', 'https://www.roblox.com/games/1'] loop
    insert into public.announcements (message, link) values ('ok', v_link);
    delete from public.announcements where message = 'ok';
  end loop;
end $$;
reset role;
-- [/regression]

-- [regression:roblox-limit] Low 7: about 20 Roblox lookups a minute per member.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e2","email":"looker@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ declare i int; begin
  for i in 1..20 loop
    assert public.take_roblox_lookup(), 'FAIL roblox-limit: lookup ' || i || ' of 20 allowed';
  end loop;
  assert not public.take_roblox_lookup(), 'FAIL roblox-limit: the 21st lookup in a minute is refused';
  begin
    perform * from private.roblox_lookups;
    raise exception 'FAIL roblox-limit: member read the lookup log';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e3","email":"looker2@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert public.take_roblox_lookup(), 'FAIL roblox-limit: each member has their own limit';
end $$;
reset role;
-- Older than a minute: no longer counted.
update private.roblox_lookups set looked_up_at = now() - interval '61 seconds'
 where user_id = '00000000-0000-0000-0000-0000000000e2';
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e2","email":"looker@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert public.take_roblox_lookup(), 'FAIL roblox-limit: allowed again after a minute';
end $$;
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000d","email":"outsider@gmail.com","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert not public.take_roblox_lookup(), 'FAIL roblox-limit: non-umich accounts get none';
end $$;
reset role;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
do $$ begin
  begin
    perform public.take_roblox_lookup();
    raise exception 'FAIL roblox-limit: anon called it';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
-- [/regression]

-------------------------------------------------------------------------------
-- Raffle: officers only; only checked-in regular members are ever entered;
-- one win per member per wheel; "not here" is out for that wheel; the pool
-- comes only from the server; no skip after the "You won" push is claimed.
-------------------------------------------------------------------------------

-- Setup (as the test runner): r1 officer, r2 owner, r3–r5 members checked in
-- to "Raffle night"; r6 checked in to another event only; r7 not checked in.
-- "Staff only" has just the officer and the owner checked in.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000f1', 'raffleofficer@umich.edu', '{"full_name":"Rae Officer"}'),
  ('00000000-0000-0000-0000-0000000000f2', 'raffleowner@umich.edu',   '{"full_name":"Oscar Owner"}'),
  ('00000000-0000-0000-0000-0000000000f3', 'rafflea@umich.edu',       '{"full_name":"Alexander Villagomez"}'),
  ('00000000-0000-0000-0000-0000000000f4', 'raffleb@umich.edu',       '{"full_name":"  bea   de la cruz  "}'),
  ('00000000-0000-0000-0000-0000000000f5', 'rafflec@umich.edu',       '{"full_name":"Cher"}'),
  ('00000000-0000-0000-0000-0000000000f6', 'raffled@umich.edu',       '{"full_name":"Dana Elsewhere"}'),
  ('00000000-0000-0000-0000-0000000000f7', 'rafflee@umich.edu',       '{"full_name":"Eli Absent"}');
insert into auth.identities (user_id, provider, provider_id, identity_data)
select u.id, 'google', u.id::text, u.raw_user_meta_data || jsonb_build_object('email', u.email)
  from auth.users u where not exists (select 1 from auth.identities i where i.user_id = u.id);
update public.profiles set is_officer = true where id = '00000000-0000-0000-0000-0000000000f1';
update public.profiles set is_officer = true, is_owner = true where id = '00000000-0000-0000-0000-0000000000f2';
update public.profiles set roblox_username = 'Alex_Builds' where id = '00000000-0000-0000-0000-0000000000f3';

do $$
declare v_night uuid; v_other uuid; v_staff uuid;
begin
  insert into public.events (title, starts_at, ends_at) values ('Raffle night', now() - interval '1 hour', now() + interval '1 hour') returning id into v_night;
  insert into public.events (title, starts_at, ends_at) values ('Other night', now() - interval '1 hour', now() + interval '1 hour') returning id into v_other;
  insert into public.events (title, starts_at, ends_at) values ('Staff only', now() - interval '1 hour', now() + interval '1 hour') returning id into v_staff;
  insert into public.attendance (event_id, user_id) values
    (v_night, '00000000-0000-0000-0000-0000000000f1'),
    (v_night, '00000000-0000-0000-0000-0000000000f2'),
    (v_night, '00000000-0000-0000-0000-0000000000f3'),
    (v_night, '00000000-0000-0000-0000-0000000000f4'),
    (v_night, '00000000-0000-0000-0000-0000000000f5'),
    (v_other, '00000000-0000-0000-0000-0000000000f6'),
    (v_staff, '00000000-0000-0000-0000-0000000000f1'),
    (v_staff, '00000000-0000-0000-0000-0000000000f2');
  perform set_config('test.r_night', v_night::text, true);
  perform set_config('test.r_staff', v_staff::text, true);

  -- "First L." (same cases as tests/raffle.test.mjs).
  assert private.raffle_short_name('Alexander Villagomez') = 'Alexander V.', 'raffle name: first name + last initial';
  assert private.raffle_short_name('  bea   de la cruz  ') = 'bea C.', 'raffle name: extra spaces, last word''s initial, upper-cased';
  assert private.raffle_short_name('Martin Luther King Jr.') = 'Martin K.', 'raffle name: Jr. is passed over';
  assert private.raffle_short_name('Cher') = 'Cher', 'raffle name: one word';
  assert private.raffle_short_name('   ') = 'Member', 'raffle name: blank';
  assert private.raffle_short_name(null) = 'Member', 'raffle name: null';
  assert private.raffle_short_name('Ann (Smith)') = 'Ann S.', 'raffle name: punctuation before the initial';

  assert private.secure_random_below(1) = 0, 'secure_random_below(1) is 0';
end $$;

-- The draw uses pgcrypto's secure random bytes, never random(); spread is even.
do $$
declare v_counts int[] := array[0, 0, 0]; v int; i int;
begin
  assert pg_get_functiondef('private.secure_random_below(int)'::regprocedure) ~ 'extensions\.gen_random_bytes',
    'raffle: secure_random_below uses pgcrypto';
  assert pg_get_functiondef('public.draw_raffle_winner(uuid)'::regprocedure) !~* '[^_]random\(',
    'raffle: draw_raffle_winner never calls random()';
  assert pg_get_functiondef('public.draw_raffle_winner(uuid)'::regprocedure) ~ 'private\.secure_random_below',
    'raffle: draw_raffle_winner picks with secure_random_below';
  for i in 1..3000 loop
    v := private.secure_random_below(3);
    assert v between 0 and 2, 'secure_random_below(3) is 0, 1 or 2';
    v_counts[v + 1] := v_counts[v + 1] + 1;
  end loop;
  assert v_counts[1] between 850 and 1150 and v_counts[2] between 850 and 1150 and v_counts[3] between 850 and 1150,
    format('secure_random_below(3) is roughly uniform: %s', v_counts);
end $$;

-- Officer: create wheels, see entrants, draw, skip, reveal.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000f1","email":"raffleofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_night uuid := current_setting('test.r_night')::uuid;
  c_members constant uuid[] := array['00000000-0000-0000-0000-0000000000f3', '00000000-0000-0000-0000-0000000000f4', '00000000-0000-0000-0000-0000000000f5']::uuid[];
  c_a constant uuid := '00000000-0000-0000-0000-0000000000f3';
  c_b constant uuid := '00000000-0000-0000-0000-0000000000f4';
  c_c constant uuid := '00000000-0000-0000-0000-0000000000f5';
  v_w1 uuid; v_w2 uuid; v_w3 uuid; v_w4 uuid;
  v_draw record; v_winners uuid[] := '{}'; v_rows int; i int;
begin
  v_w1 := public.create_raffle_wheel(v_night, E'  Robux \t gift   card ');
  assert (select name from public.raffle_wheels where id = v_w1) = 'Robux gift card', 'raffle: wheel name is tidied';
  assert (select created_by from public.raffle_wheels where id = v_w1) = '00000000-0000-0000-0000-0000000000f1',
    'raffle: created_by is the officer';
  begin
    perform public.create_raffle_wheel(v_night, '   ');
    raise exception 'FAIL raffle: blank wheel name accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_raffle_wheel(v_night, repeat('x', 61));
    raise exception 'FAIL raffle: 61-character wheel name accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_raffle_wheel(gen_random_uuid(), 'Nowhere');
    raise exception 'FAIL raffle: wheel for a missing event';
  exception when no_data_found then null; end;
  begin
    insert into public.raffle_wheels (event_id, name) values (v_night, 'Direct');
    raise exception 'FAIL raffle: officer inserted a wheel directly';
  exception when insufficient_privilege then null; end;

  -- Only checked-in regular members: never officers, the owner, other events' or absent members.
  assert (select array_agg(e.user_id order by e.user_id) from public.raffle_entrants(v_w1) e) = c_members,
    'raffle: entrants are exactly the checked-in regular members';
  assert (select array_agg(e.name order by e.name) from public.raffle_entrants(v_w1) e) = array['Alexander V.', 'Cher', 'bea C.'],
    'raffle: entrants come back as "First L."';
  assert not exists (select 1 from public.raffle_entrants(v_w1) e where e.name ilike '%alex_builds%' or e.name like '%@%'),
    'raffle: never a Roblox username or email';

  -- Three draws: three different members, all of them, then nobody is left.
  for i in 1..3 loop
    select * into v_draw from public.draw_raffle_winner(v_w1);
    assert v_draw.user_id = any (c_members), 'raffle: winner is a checked-in member';
    assert not (v_draw.user_id = any (v_winners)), 'raffle: nobody wins twice on one wheel';
    assert v_draw.name = (select x.name from (values (c_a, 'Alexander V.'), (c_b, 'bea C.'), (c_c, 'Cher')) x (id, name) where x.id = v_draw.user_id),
      'raffle: draw returns "First L."';
    assert (select status from public.raffle_draws where id = v_draw.draw_id) = 'won', 'raffle: draw recorded as won';
    assert (select drawn_by from public.raffle_draws where id = v_draw.draw_id) = '00000000-0000-0000-0000-0000000000f1',
      'raffle: drawn_by is the officer';
    v_winners := v_winners || v_draw.user_id;
    assert (select count(*) from public.raffle_entrants(v_w1)) = 3 - i, 'raffle: winners leave the wheel';
  end loop;
  begin
    perform public.draw_raffle_winner(v_w1);
    raise exception 'FAIL raffle: drew from an empty wheel';
  exception when raise_exception then
    assert sqlerrm = 'Nobody left to draw on this wheel', 'raffle: clear error when nobody is left';
  end;

  -- A new wheel: everyone is back in.
  v_w2 := public.create_raffle_wheel(v_night, 'Grand prize');
  assert (select array_agg(e.user_id order by e.user_id) from public.raffle_entrants(v_w2) e) = c_members,
    'raffle: a new wheel starts with everyone eligible';

  -- A winner whose reply got lost: the same one comes back until shown, then someone else.
  declare
    v_w uuid := public.create_raffle_wheel(v_night, 'Lost reply');
    v_a record;
    v_b record;
  begin
    select * into v_a from public.spin_raffle_wheel(v_w);
    assert (select shown_at from public.raffle_draws where id = v_a.draw_id) is null, 'raffle: a new spin is not shown yet';
    select * into v_b from public.spin_raffle_wheel(v_w);
    assert v_b.draw_id = v_a.draw_id and v_b.user_id = v_a.user_id and v_b.name = v_a.name, 'raffle: the unshown winner comes back';
    assert (select count(*) from public.raffle_draws where wheel_id = v_w) = 1, 'raffle: nobody else was drawn meanwhile';
    perform public.mark_raffle_draw_shown(v_a.draw_id);
    select * into v_b from public.spin_raffle_wheel(v_w);
    assert v_b.user_id <> v_a.user_id, 'raffle: once shown, the next spin draws someone else';
    perform public.skip_raffle_draw(v_b.draw_id);
    select * into v_b from public.spin_raffle_wheel(v_w);
    perform public.mark_raffle_draw_shown(v_b.draw_id);
    begin
      perform public.spin_raffle_wheel(v_w);
      raise exception 'FAIL raffle: spun an empty wheel';
    exception when sqlstate 'P0001' then
      assert sqlerrm = 'Nobody left to draw on this wheel', 'raffle: an empty wheel says so';
    end;
  end;

  -- [regression:raffle-no-exclude] M2: callers can't pass an exclude list; the server decides the pool.
  assert not exists (select 1 from pg_proc p where p.oid = 'public.draw_raffle_winner'::regproc and p.pronargs <> 1),
    'raffle: draw_raffle_winner takes only the wheel';
  assert to_regprocedure('public.draw_raffle_winner(uuid, uuid[])') is null, 'raffle: the exclude-list version is gone';
  -- [/regression]

  -- "Not here" takes a member off this wheel, until everyone is won or skipped.
  select * into v_draw from public.draw_raffle_winner(v_w2);
  assert v_draw.user_id = any (c_members), 'raffle: second wheel draws a checked-in member';
  perform public.skip_raffle_draw(v_draw.draw_id);
  assert (select status from public.raffle_draws where id = v_draw.draw_id) = 'skipped', 'raffle: skip is recorded';
  assert (select array_agg(e.user_id order by e.user_id) from public.raffle_entrants(v_w2) e) = array_remove(c_members, v_draw.user_id),
    'raffle: a member marked not here leaves that wheel';
  assert public.raffle_winner_full_name(v_draw.draw_id) =
         (select x.name from (values (c_a, 'Alexander Villagomez'), (c_b, 'bea   de la cruz'), (c_c, 'Cher')) x (id, name) where x.id = v_draw.user_id),
    'raffle: full name for click-to-reveal';
  v_winners := array[v_draw.user_id];
  select * into v_draw from public.draw_raffle_winner(v_w2);
  assert not (v_draw.user_id = any (v_winners)), 'raffle: the skipped member is never drawn again on that wheel';
  perform public.skip_raffle_draw(v_draw.draw_id);
  v_winners := v_winners || v_draw.user_id;
  -- The server enforces it: only the one member left can come up.
  assert (select array_agg(e.user_id) from public.raffle_entrants(v_w2) e) = array[(select m from unnest(c_members) m where not (m = any (v_winners)))],
    'raffle: skipped members are not on the wheel';
  select * into v_draw from public.draw_raffle_winner(v_w2);
  assert not (v_draw.user_id = any (v_winners)), 'raffle: skipped members are never drawn again on that wheel';
  begin
    perform public.draw_raffle_winner(v_w2);
    raise exception 'FAIL raffle: drew again after everyone was won or skipped';
  exception when raise_exception then
    assert sqlerrm = 'Nobody left to draw on this wheel', 'raffle: clear error when everyone is won or skipped';
  end;
  assert (select count(*) from public.raffle_draws where wheel_id = v_w2 and status = 'skipped') = 2, 'raffle: skips are recorded';
  begin
    perform public.skip_raffle_draw((select id from public.raffle_draws where wheel_id = v_w2 and status = 'skipped' limit 1));
    raise exception 'FAIL raffle: skipped a draw twice';
  exception when no_data_found then null; end;
  begin
    perform public.skip_raffle_draw(gen_random_uuid());
    raise exception 'FAIL raffle: skipped a missing draw';
  exception when no_data_found then null; end;

  -- A new wheel: members marked not here on another wheel are back in, and can win.
  v_w4 := public.create_raffle_wheel(v_night, 'Second chance');
  assert (select array_agg(e.user_id order by e.user_id) from public.raffle_entrants(v_w4) e) = c_members,
    'raffle: a member skipped on one wheel is eligible on a new wheel';
  for i in 1..3 loop
    select * into v_draw from public.draw_raffle_winner(v_w4);
    exit when v_draw.user_id = any (v_winners);
  end loop;
  assert v_draw.user_id = any (v_winners), 'raffle: a member skipped on one wheel can win a new wheel';
  assert public.raffle_winner_full_name((select id from public.raffle_draws where wheel_id = v_w1 and winner_user_id = c_b)) = 'bea   de la cruz',
    'raffle: full name is the profile name';

  -- Officers read the tables but can't write them directly.
  assert (select count(*) from public.raffle_wheels where event_id = v_night) = 4, 'raffle: officers read wheels';
  assert (select count(*) from public.raffle_draws d join public.raffle_wheels w on w.id = d.wheel_id where w.event_id = v_night)
       = 9 + (select count(*) from public.raffle_draws where wheel_id = v_w4),
    'raffle: officers read draws';
  begin
    update public.raffle_draws set status = 'won' where wheel_id = v_w2;
    raise exception 'FAIL raffle: officer updated a draw directly';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.raffle_draws (wheel_id, winner_user_id) values (v_w2, c_a);
    raise exception 'FAIL raffle: officer inserted a draw directly';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.raffle_draws where wheel_id = v_w2;
    raise exception 'FAIL raffle: officer deleted draws directly';
  exception when insufficient_privilege then null; end;

  -- Officers and the owner are never entered, even when nobody else is there.
  v_w3 := public.create_raffle_wheel(current_setting('test.r_staff')::uuid, 'Staff wheel');
  assert not exists (select 1 from public.raffle_entrants(v_w3)), 'raffle: officers and the owner are never entrants';
  begin
    perform public.draw_raffle_winner(v_w3);
    raise exception 'FAIL raffle: drew an officer or the owner';
  exception when raise_exception then null; end;

  perform set_config('test.r_w1', v_w1::text, true);
  perform set_config('test.r_draw', v_draw.draw_id::text, true);
end $$;
reset role;

-- Who a wheel includes: each switch on and off, in the entrants, the draws and
-- the projector. Fixed once the wheel is made. The owner is never in.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000000fa01', 'groupmember@umich.edu',    '{"full_name":"Mia Member"}'),
  ('00000000-0000-0000-0000-00000000fa02', 'groupcommittee@umich.edu', '{"full_name":"Cam Committee"}'),
  ('00000000-0000-0000-0000-00000000fa03', 'groupdirector@umich.edu',  '{"full_name":"Dee Director"}'),
  ('00000000-0000-0000-0000-00000000fa04', 'groupleft@umich.edu',      '{"full_name":"Lee Left"}'),
  ('00000000-0000-0000-0000-00000000fa05', 'groupaway@umich.edu',      '{"full_name":"Abe Away"}');
insert into auth.identities (user_id, provider, provider_id, identity_data)
select u.id, 'google', u.id::text, u.raw_user_meta_data || jsonb_build_object('email', u.email)
  from auth.users u where not exists (select 1 from auth.identities i where i.user_id = u.id);
update public.profiles set is_officer = true where id = '00000000-0000-0000-0000-00000000fa03';
update public.profiles set club_title = 'director' where id = '00000000-0000-0000-0000-00000000fa03';
update public.profiles set club_title = 'committee'
 where id in ('00000000-0000-0000-0000-00000000fa02', '00000000-0000-0000-0000-00000000fa04', '00000000-0000-0000-0000-00000000fa05');
do $$
declare v_groups uuid;
begin
  insert into public.events (title, starts_at, ends_at) values ('Groups night', now() - interval '1 hour', now() + interval '1 hour') returning id into v_groups;
  -- Everyone but fa05, who never checked in; fa04 has left. f1 is an officer, f2 the owner.
  insert into public.attendance (event_id, user_id)
  select v_groups, p.id from public.profiles p
   where p.id in ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000f2',
                  '00000000-0000-0000-0000-00000000fa01', '00000000-0000-0000-0000-00000000fa02',
                  '00000000-0000-0000-0000-00000000fa03', '00000000-0000-0000-0000-00000000fa04');
  insert into public.event_presence (event_id, user_id, status) values (v_groups, '00000000-0000-0000-0000-00000000fa04', 'left');
  perform set_config('test.r_groups', v_groups::text, true);
end $$;
-- The projector works while check-in is closed. (Before anything here shows one
-- that's open: after that, the same connection hid the mistake this guards against.)
do $$
declare v_id uuid; v_data jsonb;
begin
  insert into public.events (title, starts_at, ends_at) values ('Not open yet', now() + interval '3 days', now() + interval '3 days 2 hours') returning id into v_id;
  v_data := private.projector_payload(v_id);
  assert v_data ->> 'checkin_open' = 'false' and v_data -> 'code' = 'null', 'projector: check-in closed, so no code';
end $$;

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000f1","email":"raffleofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_groups uuid := current_setting('test.r_groups')::uuid;
  v_w uuid; v_want text[]; v_got text[]; v_drawn text[]; v_draw record; i int;
  c boolean; d boolean; o boolean;
begin
  foreach c in array array[false, true] loop
    foreach d in array array[false, true] loop
      foreach o in array array[false, true] loop
        v_w := public.create_raffle_wheel(v_groups, format('Groups %s %s %s', c, d, o), c, d, o);
        select array_agg(n order by n) into v_want
          from unnest(array['Mia M.'] || case when c then array['Cam C.'] else '{}' end
                                      || case when d then array['Dee D.'] else '{}' end
                                      || case when o then array['Rae O.'] else '{}' end) n;
        select array_agg(e.name order by e.name) into v_got from public.raffle_entrants(v_w) e;
        assert v_got = v_want, format('raffle groups: committee %s, directors %s, officers %s: %s, not %s', c, d, o, v_got, v_want);
        assert (select (w.include_committee, w.include_directors, w.include_officers) = (c, d, o) from public.raffle_wheels w where w.id = v_w),
          'raffle groups: officers can read what a wheel includes';
        -- Draw until it's empty: the same people win, nobody else.
        v_drawn := '{}';
        for i in 1..cardinality(v_want) loop
          select * into v_draw from public.draw_raffle_winner(v_w);
          v_drawn := v_drawn || v_draw.name;
        end loop;
        assert (select array_agg(n order by n) from unnest(v_drawn) n) = v_want, 'raffle groups: exactly the included people are drawn';
        begin
          perform public.draw_raffle_winner(v_w);
          raise exception 'FAIL raffle groups: drew somebody the wheel does not include';
        exception when raise_exception then
          if sqlerrm like 'FAIL%' then raise; end if;
        end;
      end loop;
    end loop;
  end loop;

  -- Left out (as the site called it before the switches) or null: off.
  v_w := public.create_raffle_wheel(p_event_id => v_groups, p_name => 'Defaults');
  assert (select array_agg(e.name) from public.raffle_entrants(v_w) e) = array['Mia M.'], 'raffle groups: all off by default';
  v_w := public.create_raffle_wheel(v_groups, 'Nulls', null, null, null);
  assert (select array_agg(e.name) from public.raffle_entrants(v_w) e) = array['Mia M.'], 'raffle groups: null is off';

  begin
    update public.raffle_wheels set include_officers = true where id = v_w;
    raise exception 'FAIL raffle groups: an officer changed a wheel''s groups directly';
  exception when insufficient_privilege then null; end;
  perform public.rename_raffle_wheel(v_w, 'Still nulls');
  perform set_config('test.r_group_wheel', v_w::text, true);
  perform public.set_projector(v_groups, 'raffle', public.create_raffle_wheel(v_groups, 'On screen', true, true, true));
end $$;
reset role;
do $$
declare v_data jsonb := private.projector_payload(current_setting('test.r_groups')::uuid);
begin
  begin
    update public.raffle_wheels set include_officers = true where id = current_setting('test.r_group_wheel')::uuid;
    raise exception 'FAIL raffle groups: changed after the wheel was made';
  exception when raise_exception then
    if sqlerrm like 'FAIL%' then raise; end if;
  end;
  assert v_data #> '{data,names}' = '["Cam C.", "Dee D.", "Mia M.", "Rae O."]', 'raffle groups: the projector has the wheel''s people';
  assert v_data::text !~* 'include', 'raffle groups: the projector isn''t told which groups are in';
end $$;
update public.profiles set is_officer = false, club_title = null
 where id in ('00000000-0000-0000-0000-00000000fa02', '00000000-0000-0000-0000-00000000fa03', '00000000-0000-0000-0000-00000000fa04', '00000000-0000-0000-0000-00000000fa05');

-- Officer: rename any wheel; delete one only while nobody has won it.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000f1","email":"raffleofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_night uuid := current_setting('test.r_night')::uuid;
  v_w1 uuid := current_setting('test.r_w1')::uuid;
  v_tmp uuid; v_skip uuid; v_draw record;
begin
  perform public.rename_raffle_wheel(v_w1, E'  Robux   gift card \t(big) ');
  assert (select name from public.raffle_wheels where id = v_w1) = 'Robux gift card (big)', 'raffle: officers rename a wheel (name tidied)';
  begin
    perform public.rename_raffle_wheel(v_w1, '  ');
    raise exception 'FAIL raffle: renamed to a blank name';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.rename_raffle_wheel(v_w1, repeat('x', 61));
    raise exception 'FAIL raffle: renamed to 61 characters';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.rename_raffle_wheel(gen_random_uuid(), 'Nowhere');
    raise exception 'FAIL raffle: renamed a missing wheel';
  exception when no_data_found then null; end;
  begin
    update public.raffle_wheels set name = 'Direct' where id = v_w1;
    raise exception 'FAIL raffle: officer renamed a wheel directly';
  exception when insufficient_privilege then null; end;

  -- No draws: deleted.
  v_tmp := public.create_raffle_wheel(v_night, 'Typo wheeel');
  perform public.delete_raffle_wheel(v_tmp);
  assert not exists (select 1 from public.raffle_wheels where id = v_tmp), 'raffle: a wheel with no draws can be deleted';

  -- Only skipped draws: deleted, with its draws.
  v_skip := public.create_raffle_wheel(v_night, 'Skipped only');
  select * into v_draw from public.draw_raffle_winner(v_skip);
  perform public.skip_raffle_draw(v_draw.draw_id);
  perform public.delete_raffle_wheel(v_skip);
  assert not exists (select 1 from public.raffle_wheels where id = v_skip), 'raffle: a wheel with only skipped draws can be deleted';
  assert not exists (select 1 from public.raffle_draws where wheel_id = v_skip), 'raffle: its skipped draws go with it';

  -- Winners: refused, with a clear message; the wheel and its draws stay.
  begin
    perform public.delete_raffle_wheel(v_w1);
    raise exception 'FAIL raffle: deleted a wheel that has winners';
  exception when raise_exception then
    assert sqlerrm = 'This wheel has winners, so it can''t be deleted', 'raffle: clear message when a wheel has winners';
  end;
  assert exists (select 1 from public.raffle_wheels where id = v_w1), 'raffle: the wheel with winners is still there';
  assert (select count(*) from public.raffle_draws where wheel_id = v_w1 and status = 'won') = 3, 'raffle: its wins are still there';

  begin
    perform public.delete_raffle_wheel(gen_random_uuid());
    raise exception 'FAIL raffle: deleted a missing wheel';
  exception when no_data_found then null; end;
  begin
    delete from public.raffle_wheels where id = v_w1;
    raise exception 'FAIL raffle: officer deleted a wheel directly';
  exception when insufficient_privilege then null; end;

  -- A wheel for the member and anon checks below.
  perform set_config('test.r_empty', public.create_raffle_wheel(v_night, 'Empty wheel')::text, true);
end $$;
reset role;

-- [regression:skip-after-notify] L1: "not here" is refused once the win's
-- "You won" push is claimed. The claim is lib/push/send.ts's update (service
-- role; here the test runner) of won, unclaimed draws on the wheel.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000f1","email":"raffleofficer@umich.edu","role":"authenticated"}', true);
do $$
declare v_wheel uuid; v_told uuid; v_untold uuid; v_rows int;
begin
  set local role authenticated;
  v_wheel := public.create_raffle_wheel(current_setting('test.r_night')::uuid, 'Notify race');
  select d.draw_id into v_told from public.draw_raffle_winner(v_wheel) d;
  reset role;
  update public.raffle_draws set notified_at = now()
   where wheel_id = v_wheel and status = 'won' and notified_at is null;
  get diagnostics v_rows = row_count;
  assert v_rows = 1, 'raffle: the push claim takes the won draw';
  set local role authenticated;
  select d.draw_id into v_untold from public.draw_raffle_winner(v_wheel) d;
  begin
    perform public.skip_raffle_draw(v_told);
    raise exception 'FAIL raffle: skipped a draw whose push was already claimed';
  exception when raise_exception then
    assert sqlerrm = 'This winner was already notified', 'raffle: clear message when the winner was already notified';
  end;
  assert (select status from public.raffle_draws where id = v_told) = 'won', 'raffle: a notified win stays won';
  -- Skip first: the claim then leaves it alone.
  perform public.skip_raffle_draw(v_untold);
  reset role;
  update public.raffle_draws set notified_at = now()
   where wheel_id = v_wheel and status = 'won' and notified_at is null;
  get diagnostics v_rows = row_count;
  assert v_rows = 0, 'raffle: a skipped draw is never claimed for a push';
  assert (select notified_at from public.raffle_draws where id = v_untold) is null, 'raffle: the skipped draw is not marked sent';
  assert pg_get_functiondef('public.skip_raffle_draw(uuid)'::regprocedure) ~ 'status = ''won'' and notified_at is null',
    'raffle: skip checks notified_at in the same UPDATE (atomic with the claim)';
end $$;
-- [/regression]

-- The database itself refuses a second win on a wheel.
do $$ begin
  begin
    insert into public.raffle_draws (wheel_id, winner_user_id)
    select wheel_id, winner_user_id from public.raffle_draws
     where wheel_id = current_setting('test.r_w1')::uuid and status = 'won' limit 1;
    raise exception 'FAIL raffle: second win on one wheel stored';
  exception when unique_violation then null; end;
end $$;

-- "You won!" on the winner's phone: their own announced wins, for 12 hours, and nothing before.
do $$ begin perform set_config('test.w_draw', (select d.id::text from public.raffle_draws d where d.wheel_id = current_setting('test.r_w1')::uuid and d.status = 'won' order by d.id limit 1), true);
  perform set_config('test.w_user', (select winner_user_id::text from public.raffle_draws where id = current_setting('test.w_draw')::uuid), true);
  update public.raffle_draws set notified_at = null where winner_user_id = current_setting('test.w_user')::uuid;
  delete from realtime.messages;
end $$;
select set_config('request.jwt.claims', json_build_object('sub', current_setting('test.w_user'), 'email', 'winner@umich.edu', 'role', 'authenticated')::text, true);
set local role authenticated;
do $$ begin assert not exists (select 1 from public.my_raffle_wins()), 'wins: nothing before it is announced'; end $$;
reset role;
do $$ begin
  -- Marked by the site's server, whose clock is ahead of the database's: it still shows at once.
  update public.raffle_draws set notified_at = now() + interval '2 seconds' where id = current_setting('test.w_draw')::uuid;
  assert (select count(*) from realtime.messages) = 1
     and exists (select 1 from realtime.messages where topic = 'wins:' || current_setting('test.w_user') and private and payload - 'id' = '{}'::jsonb), 'wins: one empty, private message, to the winner';
end $$;
set local role authenticated;
do $$ begin
  assert (select array_agg(draw_id::text) from public.my_raffle_wins()) = array[current_setting('test.w_draw')], 'wins: the winner sees it';
  assert (select prize <> '' and event_title <> '' from public.my_raffle_wins()), 'wins: with the prize and the event';
  assert not exists (select 1 from public.raffle_draws), 'wins: the draws themselves stay closed';
  perform set_config('realtime.topic', 'wins:' || current_setting('test.w_user'), true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) = 1, 'wins: the winner hears it';
end $$;
-- Anyone else: no row, no message.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f2","email":"raffleowner@umich.edu","role":"authenticated"}', true);
do $$ begin
  assert not exists (select 1 from public.my_raffle_wins() where draw_id::text = current_setting('test.w_draw')), 'wins: not someone else''s, even for the owner';
  assert (select count(*) from realtime.messages where topic = realtime.topic()) = 0, 'wins: nobody else can listen';
end $$;
select set_config('request.jwt.claims', json_build_object('sub', current_setting('test.w_user'), 'email', 'winner@gmail.com', 'role', 'authenticated')::text, true);
do $$ begin
  assert not exists (select 1 from public.my_raffle_wins()), 'wins: umich accounts only';
  assert (select count(*) from realtime.messages where topic = realtime.topic()) = 0, 'wins: umich accounts only, live too';
end $$;
reset role;
do $$ begin
  assert not has_function_privilege('anon', 'public.my_raffle_wins()', 'execute') and has_function_privilege('authenticated', 'public.my_raffle_wins()', 'execute'), 'wins: grants';
  assert not has_function_privilege('authenticated', 'private.broadcast_raffle_win()', 'execute'), 'wins: the trigger is private';
  update public.raffle_draws set notified_at = now() - interval '13 hours' where id = current_setting('test.w_draw')::uuid;
end $$;
select set_config('request.jwt.claims', json_build_object('sub', current_setting('test.w_user'), 'email', 'winner@umich.edu', 'role', 'authenticated')::text, true);
set local role authenticated;
do $$ begin assert not exists (select 1 from public.my_raffle_wins()), 'wins: gone after 12 hours'; end $$;
reset role;

-- Nobody spins again or changes the projector: a win announces itself 2 minutes
-- after the wheel stops, or when the event ends.
do $$
declare
  v_wheel uuid; v_draw uuid; v_user uuid; v_event uuid := current_setting('test.r_night')::uuid; v_ends timestamptz;
begin
  select ends_at into v_ends from public.events where id = v_event;
  update public.events set ends_at = now() + interval '1 hour' where id = v_event;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f1","email":"raffleofficer@umich.edu","role":"authenticated"}', true);
  v_wheel := public.create_raffle_wheel(v_event, 'Last spin');
  select d.draw_id into v_draw from public.draw_raffle_winner(v_wheel) d;
  select winner_user_id into v_user from public.raffle_draws where id = v_draw;

  -- Shown 100 seconds ago: not yet, and "Not here?" still works (checked last, on another draw).
  update public.raffle_draws set shown_at = now() - interval '100 seconds' where id = v_draw;
  assert public.raffle_win_due_in(v_draw) = 20, 'due wins: 2 minutes after the wheel stops';
  assert not exists (select 1 from public.claim_due_raffle_wins() c where c = v_draw), 'due wins: not before';
  -- The event ends first.
  update public.events set ends_at = now() + interval '5 seconds' where id = v_event;
  assert public.raffle_win_due_in(v_draw) = 5, 'due wins: when the event ends, if that is sooner';
  -- The wheel stopped after the end: it still gets its 2 minutes.
  update public.events set ends_at = now() - interval '110 seconds' where id = v_event;
  assert public.raffle_win_due_in(v_draw) = 20, 'due wins: a spin after the end gets 2 minutes too';
  -- Never shown: the end of the event.
  update public.events set ends_at = now() + interval '1 hour' where id = v_event;
  update public.raffle_draws set shown_at = null where id = v_draw;
  assert public.raffle_win_due_in(v_draw) = 3600, 'due wins: never shown, so at the end';
  -- Spun on the projector, and every officer's screen was off before it stopped.
  insert into public.event_projector (event_id, spin, spun_at) values (v_event, jsonb_build_object('draw_id', v_draw), now() - interval '100 seconds')
    on conflict (event_id) do update set spin = excluded.spin, spun_at = excluded.spun_at;
  assert public.raffle_win_due_in(v_draw) = 36, 'due wins: spun on the projector counts from when it stops';

  -- Due: the winner sees it even before the server has claimed it, and it can't be taken back.
  update public.raffle_draws set shown_at = now() - interval '121 seconds' where id = v_draw;
  perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'email', 'winner@umich.edu', 'role', 'authenticated')::text, true);
  assert exists (select 1 from public.my_raffle_wins() m where m.draw_id = v_draw), 'due wins: on the phone by itself';
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f1","email":"raffleofficer@umich.edu","role":"authenticated"}', true);
  begin
    perform public.skip_raffle_draw(v_draw);
    raise exception 'FAIL due wins: taken back after it was due';
  exception when raise_exception then assert sqlerrm = 'This winner was already notified', 'due wins: a clear refusal'; end;
  assert (select count(*) from public.claim_due_raffle_wins() c where c = v_draw) = 1, 'due wins: claimed';
  assert not exists (select 1 from public.claim_due_raffle_wins()), 'due wins: once';
  assert public.raffle_win_due_in(v_draw) is null, 'due wins: nothing left to wait for';

  -- "Not here?" in time: never announced.
  v_wheel := public.create_raffle_wheel(v_event, 'Not here in time');
  select d.draw_id into v_draw from public.draw_raffle_winner(v_wheel) d;
  update public.raffle_draws set shown_at = now() - interval '100 seconds' where id = v_draw;
  perform public.skip_raffle_draw(v_draw);
  update public.raffle_draws set shown_at = now() - interval '10 minutes' where id = v_draw;
  assert public.raffle_win_due_in(v_draw) is null and not exists (select 1 from public.claim_due_raffle_wins()), 'due wins: not a skipped one';

  -- Old wins from before this are left alone.
  v_wheel := public.create_raffle_wheel(v_event, 'Last month');
  select d.draw_id into v_draw from public.draw_raffle_winner(v_wheel) d;
  update public.raffle_draws set shown_at = now() - interval '13 hours', drawn_at = now() - interval '13 hours' where id = v_draw;
  assert not exists (select 1 from public.claim_due_raffle_wins()), 'due wins: not old ones';

  assert not has_function_privilege('authenticated', 'public.claim_due_raffle_wins()', 'execute')
     and not has_function_privilege('anon', 'public.claim_due_raffle_wins()', 'execute')
     and not has_function_privilege('authenticated', 'public.raffle_win_due_in(uuid)', 'execute')
     and not has_function_privilege('anon', 'public.raffle_win_due_in(uuid)', 'execute')
     and has_function_privilege('service_role', 'public.claim_due_raffle_wins()', 'execute')
     and has_function_privilege('service_role', 'public.raffle_win_due_in(uuid)', 'execute'), 'due wins: the server only';

  delete from public.event_projector where event_id = v_event;
  update public.events set ends_at = v_ends where id = v_event;
end $$;

-- The owner runs raffles too.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000f2","email":"raffleowner@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.raffle_entrants(current_setting('test.r_w1')::uuid)) = 0, 'raffle: the owner can read entrants';
end $$;
reset role;

-- Members (even ones checked in and drawn): no functions, no rows.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000f3","email":"rafflea@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_w1 uuid := current_setting('test.r_w1')::uuid; v_draw uuid := current_setting('test.r_draw')::uuid;
begin
  assert not exists (select 1 from public.raffle_wheels), 'raffle: members read no wheels';
  assert not exists (select 1 from public.raffle_draws), 'raffle: members read no draws (not even their own)';
  begin
    perform public.create_raffle_wheel(current_setting('test.r_night')::uuid, 'Mine');
    raise exception 'FAIL raffle: member created a wheel';
  exception when insufficient_privilege then null; end;
  begin
    perform public.raffle_entrants(v_w1);
    raise exception 'FAIL raffle: member read entrants';
  exception when insufficient_privilege then null; end;
  begin
    perform public.draw_raffle_winner(v_w1);
    raise exception 'FAIL raffle: member drew a winner';
  exception when insufficient_privilege then null; end;
  begin
    perform public.skip_raffle_draw(v_draw);
    raise exception 'FAIL raffle: member skipped a draw';
  exception when insufficient_privilege then null; end;
  begin
    perform public.spin_raffle_wheel(v_w1);
    raise exception 'FAIL raffle: member spun a wheel';
  exception when insufficient_privilege then null; end;
  begin
    perform public.mark_raffle_draw_shown(v_draw);
    raise exception 'FAIL raffle: member marked a draw shown';
  exception when insufficient_privilege then null; end;
  begin
    perform public.raffle_winner_full_name(v_draw);
    raise exception 'FAIL raffle: member read a winner''s full name';
  exception when insufficient_privilege then null; end;
  begin
    perform public.rename_raffle_wheel(v_w1, 'Mine now');
    raise exception 'FAIL raffle: member renamed a wheel';
  exception when insufficient_privilege then null; end;
  begin
    perform public.delete_raffle_wheel(current_setting('test.r_empty')::uuid);
    raise exception 'FAIL raffle: member deleted a wheel';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.raffle_wheels (event_id, name) values (current_setting('test.r_night')::uuid, 'Mine');
    raise exception 'FAIL raffle: member inserted a wheel';
  exception when insufficient_privilege then null; end;
  begin
    perform private.raffle_eligible(current_setting('test.r_night')::uuid, true, true, true);
    raise exception 'FAIL raffle: member called the eligibility rule';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Signed out: nothing at all.
select set_config('request.jwt.claims', '', true);
set local role anon;
do $$
declare v_w1 uuid := current_setting('test.r_w1')::uuid; v_draw uuid := current_setting('test.r_draw')::uuid;
begin
  begin
    perform 1 from public.raffle_wheels;
    raise exception 'FAIL raffle: anon read wheels';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from public.raffle_draws;
    raise exception 'FAIL raffle: anon read draws';
  exception when insufficient_privilege then null; end;
  begin
    perform public.create_raffle_wheel(current_setting('test.r_night')::uuid, 'Anon');
    raise exception 'FAIL raffle: anon created a wheel';
  exception when insufficient_privilege then null; end;
  begin
    perform public.raffle_entrants(v_w1);
    raise exception 'FAIL raffle: anon read entrants';
  exception when insufficient_privilege then null; end;
  begin
    perform public.draw_raffle_winner(v_w1);
    raise exception 'FAIL raffle: anon drew a winner';
  exception when insufficient_privilege then null; end;
  begin
    perform public.skip_raffle_draw(v_draw);
    raise exception 'FAIL raffle: anon skipped a draw';
  exception when insufficient_privilege then null; end;
  begin
    perform public.spin_raffle_wheel(v_w1);
    raise exception 'FAIL raffle: anon spun a wheel';
  exception when insufficient_privilege then null; end;
  begin
    perform public.mark_raffle_draw_shown(v_draw);
    raise exception 'FAIL raffle: anon marked a draw shown';
  exception when insufficient_privilege then null; end;
  begin
    perform public.raffle_winner_full_name(v_draw);
    raise exception 'FAIL raffle: anon read a full name';
  exception when insufficient_privilege then null; end;
  begin
    perform public.rename_raffle_wheel(v_w1, 'Anon');
    raise exception 'FAIL raffle: anon renamed a wheel';
  exception when insufficient_privilege then null; end;
  begin
    perform public.delete_raffle_wheel(current_setting('test.r_empty')::uuid);
    raise exception 'FAIL raffle: anon deleted a wheel';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

do $$ begin
  assert exists (select 1 from public.raffle_wheels where id = current_setting('test.r_empty')::uuid),
    'raffle: members and anon did not delete the wheel';
  assert (select name from public.raffle_wheels where id = current_setting('test.r_w1')::uuid) = 'Robux gift card (big)',
    'raffle: members and anon did not rename the wheel';
end $$;

-------------------------------------------------------------------------------
-- Live questions: officers ask, close, show and hide; members checked in to
-- that event answer once; answers are anonymous to everyone (no grants on
-- question_answers, nothing returns sender_id); live updates are empty.
-------------------------------------------------------------------------------

-- Setup (as the test runner): d1 officer; d2, d3, d6 checked in to "Question
-- night"; d4 checked in to another event only; d5 not checked in anywhere.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000d1', 'askofficer@umich.edu', '{"full_name":"Quinn Asker"}'),
  ('00000000-0000-0000-0000-0000000000d2', 'answera@umich.edu',    '{"full_name":"Ada Answer"}'),
  ('00000000-0000-0000-0000-0000000000d3', 'answerb@umich.edu',    '{"full_name":"Ben Answer"}'),
  ('00000000-0000-0000-0000-0000000000d4', 'answerc@umich.edu',    '{"full_name":"Cal Elsewhere"}'),
  ('00000000-0000-0000-0000-0000000000d5', 'answerd@umich.edu',    '{"full_name":"Dee Absent"}'),
  ('00000000-0000-0000-0000-0000000000d6', 'answere@umich.edu',    '{"full_name":"Eve Late"}');
insert into auth.identities (user_id, provider, provider_id, identity_data)
select u.id, 'google', u.id::text, u.raw_user_meta_data || jsonb_build_object('email', u.email)
  from auth.users u where not exists (select 1 from auth.identities i where i.user_id = u.id);
update public.profiles set is_officer = true where id = '00000000-0000-0000-0000-0000000000d1';
do $$
declare v_e uuid; v_f uuid;
begin
  insert into public.events (title, starts_at, ends_at) values ('Question night', now() - interval '1 hour', now() + interval '1 hour') returning id into v_e;
  insert into public.events (title, starts_at, ends_at) values ('Other question night', now() - interval '1 hour', now() + interval '1 hour') returning id into v_f;
  insert into public.attendance (event_id, user_id) values
    (v_e, '00000000-0000-0000-0000-0000000000d2'),
    (v_e, '00000000-0000-0000-0000-0000000000d3'),
    (v_e, '00000000-0000-0000-0000-0000000000d6'),
    (v_f, '00000000-0000-0000-0000-0000000000d4');
  perform set_config('test.q_event', v_e::text, true);
  perform set_config('test.q_other', v_f::text, true);
end $$;

-- Officer: ask (one open at a time), read questions, never read answers directly.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000d1","email":"askofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_e uuid := current_setting('test.q_event')::uuid; v_q uuid;
begin
  v_q := public.ask_event_question(v_e, E'  What   should we build \t next? ');
  assert (select text from public.event_questions where id = v_q) = 'What should we build next?', 'questions: text is tidied';
  assert (select is_open and closed_at is null from public.event_questions where id = v_q), 'questions: a new question is open';
  assert (select created_by from public.event_questions where id = v_q) = '00000000-0000-0000-0000-0000000000d1', 'questions: created_by is the officer';
  begin
    perform public.ask_event_question(v_e, 'A second one?');
    raise exception 'FAIL questions: two open questions at one event';
  exception when raise_exception then
    assert sqlerrm = 'Close the open question first', 'questions: clear message when one is already open';
  end;
  begin
    perform public.ask_event_question(v_e, '   ');
    raise exception 'FAIL questions: blank question accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.ask_event_question(v_e, repeat('x', 141));
    raise exception 'FAIL questions: 141-character question accepted';
  exception when invalid_parameter_value then null; end;
  perform public.ask_event_question(current_setting('test.q_other')::uuid, repeat('y', 140)); -- 140 is fine
  begin
    perform public.ask_event_question(gen_random_uuid(), 'Nowhere?');
    raise exception 'FAIL questions: asked at a missing event';
  exception when no_data_found then null; end;
  begin
    insert into public.event_questions (event_id, text) values (v_e, 'Direct?');
    raise exception 'FAIL questions: officer inserted a question directly';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from public.question_answers;
    raise exception 'FAIL questions: officer read the answers table (and its senders)';
  exception when insufficient_privilege then null; end;
  perform set_config('test.q1', v_q::text, true);
end $$;
reset role;

-- Checked-in member d2: sees the question, answers once, can't do officer things.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000d2","email":"answera@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_q uuid := current_setting('test.q1')::uuid; v_e uuid := current_setting('test.q_event')::uuid; v_row record;
begin
  select * into v_row from public.my_open_questions();
  assert v_row.question_id = v_q and v_row.event_id = v_e and v_row.text = 'What should we build next?' and v_row.event_title = 'Question night'
     and not v_row.answered, 'questions: a checked-in member sees the open question';
  assert (select count(*) from public.my_open_questions()) = 1, 'questions: only their own events'' questions';
  begin
    perform public.answer_event_question(v_q, repeat('z', 51));
    raise exception 'FAIL questions: 51-character answer accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.answer_event_question(v_q, '   ');
    raise exception 'FAIL questions: blank answer accepted';
  exception when invalid_parameter_value then null; end;
  perform public.answer_event_question(v_q, E'  An   obby\t');
  assert (select answered from public.my_open_questions()), 'questions: answered is true after sending';
  begin
    perform public.answer_event_question(v_q, 'Changed my mind');
    raise exception 'FAIL questions: second answer accepted';
  exception when raise_exception then
    assert sqlerrm = 'You already answered this question', 'questions: clear message for a second answer';
  end;

  assert not exists (select 1 from public.event_questions), 'questions: members read no questions table rows';
  begin
    perform 1 from public.question_answers;
    raise exception 'FAIL questions: member read answers';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.question_answers (question_id, sender_id, text) values (v_q, auth.uid(), 'Sneaky');
    raise exception 'FAIL questions: member inserted an answer directly';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_question_answers(v_q);
    raise exception 'FAIL questions: member listed answers';
  exception when insufficient_privilege then null; end;
  begin
    perform public.ask_event_question(v_e, 'Mine?');
    raise exception 'FAIL questions: member asked a question';
  exception when insufficient_privilege then null; end;
  begin
    perform public.close_event_question(v_q);
    raise exception 'FAIL questions: member closed a question';
  exception when insufficient_privilege then null; end;
  begin
    perform public.show_question_answer(gen_random_uuid());
    raise exception 'FAIL questions: member showed an answer';
  exception when insufficient_privilege then null; end;
  begin
    perform public.hide_question_answer(gen_random_uuid());
    raise exception 'FAIL questions: member hid an answer';
  exception when insufficient_privilege then null; end;

  perform set_config('realtime.topic', 'question:' || v_e, true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) >= 1,
    'questions: checked-in members receive question changes';
  perform set_config('realtime.topic', 'answers:' || v_e, true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) = 0,
    'questions: members cannot listen to answers';
  perform set_config('realtime.topic', 'question:' || current_setting('test.q_other'), true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) = 0,
    'questions: members cannot listen to other events'' questions';
end $$;
reset role;

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000d3","email":"answerb@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.answer_event_question(current_setting('test.q1')::uuid, '<b>Racing</b> & stuff');
end $$;
reset role;

-- Members of another event, and members not checked in: nothing.
do $$
declare v_who text;
begin
  foreach v_who in array array['d4:answerc', 'd5:answerd'] loop
    perform set_config('request.jwt.claims', format('{"sub":"00000000-0000-0000-0000-0000000000%s","email":"%s@umich.edu","role":"authenticated"}',
      split_part(v_who, ':', 1), split_part(v_who, ':', 2)), true);
    set local role authenticated;
    assert not exists (select 1 from public.my_open_questions() m where m.event_id = current_setting('test.q_event')::uuid),
      format('questions: %s does not see the question', v_who);
    begin
      perform public.answer_event_question(current_setting('test.q1')::uuid, 'Let me in');
      raise exception 'FAIL questions: % answered without being checked in', v_who;
    exception when insufficient_privilege then null; end;
    begin
      perform public.answer_event_question(gen_random_uuid(), 'Guess');
      raise exception 'FAIL questions: % answered a missing question', v_who;
    exception when insufficient_privilege then null; end;
    perform set_config('realtime.topic', 'question:' || current_setting('test.q_event'), true);
    assert (select count(*) from realtime.messages where topic = realtime.topic()) = 0,
      format('questions: %s cannot listen to the question channel', v_who);
    reset role;
  end loop;
end $$;
-- d4 does see their own event's question.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000d4","email":"answerc@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.my_open_questions()) = 1, 'questions: members see their own event''s question';
end $$;
reset role;

-- Signed out: nothing at all.
select set_config('request.jwt.claims', '', true);
set local role anon;
do $$
declare v_q uuid := current_setting('test.q1')::uuid;
begin
  begin
    perform 1 from public.event_questions;
    raise exception 'FAIL questions: anon read questions';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from public.question_answers;
    raise exception 'FAIL questions: anon read answers';
  exception when insufficient_privilege then null; end;
  begin
    perform public.my_open_questions();
    raise exception 'FAIL questions: anon called my_open_questions';
  exception when insufficient_privilege then null; end;
  begin
    perform public.answer_event_question(v_q, 'Anon');
    raise exception 'FAIL questions: anon answered';
  exception when insufficient_privilege then null; end;
  begin
    perform public.ask_event_question(current_setting('test.q_event')::uuid, 'Anon?');
    raise exception 'FAIL questions: anon asked';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_question_answers(v_q);
    raise exception 'FAIL questions: anon listed answers';
  exception when insufficient_privilege then null; end;
  begin
    perform public.close_event_question(v_q);
    raise exception 'FAIL questions: anon closed a question';
  exception when insufficient_privilege then null; end;
  begin
    perform public.show_question_answer(gen_random_uuid());
    raise exception 'FAIL questions: anon showed an answer';
  exception when insufficient_privilege then null; end;
  begin
    perform public.hide_question_answer(gen_random_uuid());
    raise exception 'FAIL questions: anon hid an answer';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Nothing in the API ever exposes the sender: no function returns it, no
-- view or other table has it, and the live messages are empty.
do $$ begin
  assert not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and (pg_get_function_result(p.oid) ilike '%sender%' or pg_get_function_result(p.oid) ilike '%user_id%' and p.proname ~ 'question|answer')
  ), 'questions: no public function returns a sender';
  assert not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and column_name = 'sender_id' and table_name <> 'question_answers'
  ), 'questions: no view or other table carries sender_id';
  assert not has_table_privilege('authenticated', 'public.question_answers', 'select')
     and not has_table_privilege('anon', 'public.question_answers', 'select')
     and not has_column_privilege('authenticated', 'public.question_answers', 'sender_id', 'select'),
    'questions: the API roles have no access to the answers table';
  assert not exists (
    select 1 from realtime.messages
     where (topic like 'question:%' or topic like 'answers:%') and (payload - 'id') <> '{}'::jsonb
  ), 'questions: live messages are empty (never a sender or text)';
end $$;

-- Officer: list (no sender), show, hide, close.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000d1","email":"askofficer@umich.edu","role":"authenticated"}', true);
-- [regression:answer-times] M1: newest first, but no exact time for officers.
-- (Checked as the test runner, who can read the table to compare.)
do $$
declare v_q uuid := current_setting('test.q1')::uuid;
begin
  assert (select array_agg(l.id) from public.list_question_answers(v_q) l)
       = (select array_agg(a.id order by a.created_at desc, a.id) from public.question_answers a where a.question_id = v_q),
    'questions: answers come newest first';
  assert pg_get_function_result('public.list_question_answers(uuid)'::regprocedure)
       = 'TABLE(id uuid, text text, shown boolean, hidden boolean)',
    'questions: officers get no answer times';
end $$;
-- [/regression]
set local role authenticated;
do $$
declare v_q uuid := current_setting('test.q1')::uuid; v_e uuid := current_setting('test.q_event')::uuid; v_obby uuid; v_racing uuid;
begin
  assert (select count(*) from public.list_question_answers(v_q)) = 2, 'questions: officers list every answer';
  assert exists (select 1 from public.list_question_answers(v_q) l where l.text = '<b>Racing</b> & stuff'),
    'questions: answers are stored as typed (shown as plain text by the site)';
  select l.id into v_obby from public.list_question_answers(v_q) l where l.text = 'An obby';
  select l.id into v_racing from public.list_question_answers(v_q) l where l.text <> 'An obby';
  assert (select not shown and not hidden from public.list_question_answers(v_q) l where l.id = v_obby), 'questions: new answers are neither shown nor hidden';

  perform public.show_question_answer(v_obby);
  assert (select shown and not hidden from public.list_question_answers(v_q) l where l.id = v_obby), 'questions: show';
  perform public.hide_question_answer(v_obby);
  assert (select hidden and not shown from public.list_question_answers(v_q) l where l.id = v_obby), 'questions: hide takes it off the projector';
  perform public.show_question_answer(v_obby);
  assert (select shown and not hidden from public.list_question_answers(v_q) l where l.id = v_obby), 'questions: show again un-hides';
  perform public.hide_question_answer(v_racing);
  begin
    perform public.show_question_answer(gen_random_uuid());
    raise exception 'FAIL questions: showed a missing answer';
  exception when no_data_found then null; end;
  begin
    update public.event_questions set is_open = false where id = v_q;
    raise exception 'FAIL questions: officer closed a question directly';
  exception when insufficient_privilege then null; end;

  perform set_config('realtime.topic', 'answers:' || v_e, true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) >= 6, 'questions: officers receive answer changes';

  perform public.close_event_question(v_q);
  assert (select not is_open and closed_at is not null from public.event_questions where id = v_q), 'questions: close';
  begin
    perform public.close_event_question(v_q);
    raise exception 'FAIL questions: closed a question twice';
  exception when no_data_found then null; end;
  -- Past questions keep their answers.
  assert (select count(*) from public.list_question_answers(v_q)) = 2, 'questions: closed questions keep their answers';

  -- A new question after closing: allowed, and everyone may answer it once.
  perform set_config('test.q2', public.ask_event_question(v_e, 'Favorite game?')::text, true);
end $$;
reset role;

-- After Close: gone for members, and a closed question refuses answers.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000d6","email":"answere@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select array_agg(m.question_id) from public.my_open_questions() m) = array[current_setting('test.q2')::uuid],
    'questions: a closed question is gone from the popup';
  begin
    perform public.answer_event_question(current_setting('test.q1')::uuid, 'Too late');
    raise exception 'FAIL questions: answered a closed question';
  exception when raise_exception then
    assert sqlerrm = 'This question is closed', 'questions: clear message for a closed question';
  end;
end $$;
reset role;

-- [regression:answer-lock] L6: answering locks the question row (FOR SHARE)
-- before it checks is_open, so Close (an UPDATE, FOR NO KEY UPDATE) waits for
-- an answer in progress, and an answer waits for Close and then sees it
-- closed. The insert's foreign key check alone (FOR KEY SHARE) doesn't
-- conflict with Close. Concurrency can't run in this one-connection runner;
-- the two-connection check was run by hand (results kept outside the repo).
do $$ begin
  assert pg_get_functiondef('public.answer_event_question(uuid, text)'::regprocedure)
       ~* 'from public\.event_questions where id = p_question_id for (share|update);',
    'questions: answering locks the question row while it checks is_open';
end $$;
-- [/regression]
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000d2","email":"answera@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.answer_event_question(current_setting('test.q2')::uuid, 'Racing');
  assert (select answered from public.my_open_questions()), 'questions: one answer per question, not per event';
end $$;
reset role;

-- A member's sign-in account removed by hand (dashboard): their answer stays, with no sender.
alter table public.attendance disable trigger attendance_protect; -- they attended, so this is refused otherwise
delete from auth.users where id = '00000000-0000-0000-0000-0000000000d3';
alter table public.attendance enable trigger attendance_protect;
do $$ begin
  assert exists (select 1 from public.question_answers where text = '<b>Racing</b> & stuff' and sender_id is null),
    'questions: answers stay (anonymous) when a member is deleted';
end $$;

-- Deleting questions: officers only; the answers go with it; an open question
-- disappears for members (with a live "changed").
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000d2","email":"answera@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  begin
    perform public.delete_event_question(current_setting('test.q2')::uuid);
    raise exception 'FAIL questions: member deleted a question';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.event_questions where id = current_setting('test.q2')::uuid;
    raise exception 'FAIL questions: member deleted a question directly';
  exception when insufficient_privilege then null; end;
  assert (select count(*) from public.my_open_questions()) = 1, 'questions: still open after a member tried to delete it';
end $$;
reset role;

select set_config('request.jwt.claims', '', true);
set local role anon;
do $$ begin
  begin
    perform public.delete_event_question(current_setting('test.q2')::uuid);
    raise exception 'FAIL questions: anon deleted a question';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

do $$ begin
  assert (select count(*) from public.question_answers where question_id = current_setting('test.q2')::uuid) = 1,
    'questions: setup: the open question has an answer';
  assert (select count(*) from public.question_answers where question_id = current_setting('test.q1')::uuid) = 2,
    'questions: setup: the closed question has two answers';
end $$;

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000d1","email":"askofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_e uuid := current_setting('test.q_event')::uuid;
  v_q_before int; v_a_before int;
begin
  begin
    delete from public.event_questions where id = current_setting('test.q2')::uuid;
    raise exception 'FAIL questions: officer deleted a question directly';
  exception when insufficient_privilege then null; end;

  perform set_config('realtime.topic', 'question:' || v_e, true);
  v_q_before := (select count(*) from realtime.messages where topic = realtime.topic());
  perform set_config('realtime.topic', 'answers:' || v_e, true);
  v_a_before := (select count(*) from realtime.messages where topic = realtime.topic());

  -- The open question: deleted (so closed), with a live update for the popup and screens.
  perform public.delete_event_question(current_setting('test.q2')::uuid);
  assert not exists (select 1 from public.event_questions where id = current_setting('test.q2')::uuid), 'questions: officer deletes the open question';
  perform set_config('realtime.topic', 'question:' || v_e, true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) > v_q_before,
    'questions: deleting sends a question change (the popup disappears)';
  perform set_config('realtime.topic', 'answers:' || v_e, true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) > v_a_before,
    'questions: deleting sends an answers change (officer screens and the projector)';

  -- A past question.
  perform public.delete_event_question(current_setting('test.q1')::uuid);
  assert not exists (select 1 from public.event_questions where event_id = v_e), 'questions: officer deletes a past question';
  assert not exists (select 1 from public.list_question_answers(current_setting('test.q1')::uuid)), 'questions: no answers listed afterwards';
  begin
    perform public.delete_event_question(current_setting('test.q1')::uuid);
    raise exception 'FAIL questions: deleted a question twice';
  exception when no_data_found then null; end;
  begin
    perform public.delete_event_question(gen_random_uuid());
    raise exception 'FAIL questions: deleted a missing question';
  exception when no_data_found then null; end;
  assert not exists (
    select 1 from realtime.messages
     where (topic like 'question:%' or topic like 'answers:%') and (payload - 'id') <> '{}'::jsonb
  ), 'questions: delete broadcasts are empty too';
end $$;
reset role;

-- The answers are gone for good, and the popup is gone for the member.
do $$ begin
  assert not exists (select 1 from public.question_answers
                      where question_id in (current_setting('test.q1')::uuid, current_setting('test.q2')::uuid)),
    'questions: deleting a question deletes all its answers';
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000d2","email":"answera@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert not exists (select 1 from public.my_open_questions()), 'questions: a deleted question is gone from the popup';
  begin
    perform public.answer_event_question(current_setting('test.q2')::uuid, 'Too late');
    raise exception 'FAIL questions: answered a deleted question';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-------------------------------------------------------------------------------
-- Manual attendance: only the owner adds or removes; open or closed check-in,
-- after the event too; existing umich.edu members only; duplicates do
-- nothing; remove never touches a real check-in; counts everywhere but
-- check-in timing.
-------------------------------------------------------------------------------

-- Setup (as the test runner): a1 owner, a2 officer, a3 member (added by hand),
-- a4 member (real check-ins), a5 a profile whose account isn't umich.edu.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000a1', 'manualowner@umich.edu',   '{"full_name":"Mona Owner"}'),
  ('00000000-0000-0000-0000-0000000000a2', 'manualofficer@umich.edu', '{"full_name":"Milo Officer"}'),
  ('00000000-0000-0000-0000-0000000000a3', 'manuala@umich.edu',       '{"full_name":"Jane Doe"}'),
  ('00000000-0000-0000-0000-0000000000a4', 'manualb@umich.edu',       '{"full_name":"Ben Checkin"}'),
  ('00000000-0000-0000-0000-0000000000a5', 'manualout@gmail.com',     '{"full_name":"Gus Gmail"}');
insert into auth.identities (user_id, provider, provider_id, identity_data)
select u.id, 'google', u.id::text, u.raw_user_meta_data || jsonb_build_object('email', u.email)
  from auth.users u where not exists (select 1 from auth.identities i where i.user_id = u.id);
-- The trigger never makes a profile for a non-umich account; force one to test the email check.
insert into public.profiles (id, uniqname, full_name) values ('00000000-0000-0000-0000-0000000000a5', 'manualout', 'Gus Gmail');
update public.profiles set is_officer = true, is_owner = true where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set is_officer = true where id = '00000000-0000-0000-0000-0000000000a2';

do $$
declare v_live uuid; v_ended uuid; v_future uuid;
begin
  insert into public.events (title, starts_at, ends_at, checkin_open)
  values ('Manual live', now() - interval '1 hour', now() + interval '1 hour', false) returning id into v_live;
  insert into public.events (title, starts_at, ends_at, checkin_open)
  values ('Manual ended', now() - interval '3 hours', now() - interval '1 hour', true) returning id into v_ended;
  insert into public.events (title, starts_at, ends_at)
  values ('Manual future', now() + interval '1 day', now() + interval '1 day 2 hours') returning id into v_future;
  insert into public.attendance (event_id, user_id) values
    (v_live, '00000000-0000-0000-0000-0000000000a4'),
    (v_ended, '00000000-0000-0000-0000-0000000000a4');
  perform set_config('test.m_live', v_live::text, true);
  perform set_config('test.m_ended', v_ended::text, true);
  perform set_config('test.m_future', v_future::text, true);

  assert not exists (select 1 from public.attendance where is_manual or added_by is not null),
    'manual: every existing check-in is a normal one';
  assert not public.checkin_is_open((select e from public.events e where e.id = v_live)), 'manual: live event check-in is closed';
  assert not public.checkin_is_open((select e from public.events e where e.id = v_ended)), 'manual: ended event check-in is closed';
  begin
    insert into public.attendance (event_id, user_id, added_by)
    values (v_future, '00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000a1');
    raise exception 'FAIL manual: added_by on a normal check-in';
  exception when check_violation then null; end;
end $$;

-- The owner: add (closed check-in, live and ended events), duplicates, refusals, remove.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000a1","email":"manualowner@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_live uuid := current_setting('test.m_live')::uuid;
  v_ended uuid := current_setting('test.m_ended')::uuid;
  v_row public.attendance%rowtype;
  v_payload jsonb;
  v_rows int;
begin
  assert public.owner_add_attendance(v_live, '00000000-0000-0000-0000-0000000000a3') = 'added',
    'manual: owner adds a member to a live event with check-in closed';
  select * into v_row from public.attendance where event_id = v_live and user_id = '00000000-0000-0000-0000-0000000000a3';
  assert v_row.is_manual and v_row.added_by = '00000000-0000-0000-0000-0000000000a1',
    'manual: the entry is marked manual, with who added it';
  assert v_row.checked_in_at > now() - interval '1 minute' and v_row.checked_in_at <= clock_timestamp(),
    'manual: the entry records when it was added';
  select payload into v_payload from realtime.messages
   where topic = 'attendance:' || v_live and event = 'count'
   order by inserted_at desc, id desc limit 1;
  assert (v_payload ->> 'count')::int = 2, 'manual: adding broadcasts the new live count';

  assert public.owner_add_attendance(v_live, '00000000-0000-0000-0000-0000000000a3') = 'already_attended',
    'manual: adding someone twice does nothing and says so';
  assert public.owner_add_attendance(v_live, '00000000-0000-0000-0000-0000000000a4') = 'already_attended',
    'manual: adding someone already checked in does nothing and says so';
  assert not (select is_manual from public.attendance where event_id = v_live and user_id = '00000000-0000-0000-0000-0000000000a4'),
    'manual: a real check-in stays a real check-in';
  assert (select count(*) from public.attendance where event_id = v_live) = 2, 'manual: no duplicate rows';

  assert public.owner_add_attendance(v_ended, '00000000-0000-0000-0000-0000000000a3') = 'added',
    'manual: owner adds a member after the event has ended';
  assert public.owner_add_attendance(v_ended, '00000000-0000-0000-0000-0000000000a2') = 'added',
    'manual: officers can be added as attendees too';

  begin
    perform public.owner_add_attendance(current_setting('test.m_future')::uuid, '00000000-0000-0000-0000-0000000000a3');
    raise exception 'FAIL manual: added to an event that hasn''t started';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.owner_add_attendance(v_live, gen_random_uuid());
    raise exception 'FAIL manual: added an unknown user';
  exception when no_data_found then null; end;
  begin
    perform public.owner_add_attendance(v_live, '00000000-0000-0000-0000-00000000000d'); -- gmail, no profile
    raise exception 'FAIL manual: added an account that never signed up';
  exception when no_data_found then null; end;
  begin
    perform public.owner_add_attendance(v_live, '00000000-0000-0000-0000-0000000000a5'); -- profile, gmail account
    raise exception 'FAIL manual: added a non-umich account';
  exception when no_data_found then null; end;
  begin
    perform public.owner_add_attendance(gen_random_uuid(), '00000000-0000-0000-0000-0000000000a3');
    raise exception 'FAIL manual: added to an unknown event';
  exception when no_data_found then null; end;

  -- Remove never deletes a real check-in.
  begin
    perform public.owner_remove_attendance(v_live, '00000000-0000-0000-0000-0000000000a4');
    raise exception 'FAIL manual: removed a real check-in';
  exception when raise_exception then null; end;
  assert exists (select 1 from public.attendance where event_id = v_live and user_id = '00000000-0000-0000-0000-0000000000a4'),
    'manual: the real check-in is still there';

  assert public.owner_remove_attendance(v_live, '00000000-0000-0000-0000-0000000000a3') = 'removed',
    'manual: owner removes a manual entry';
  assert not exists (select 1 from public.attendance where event_id = v_live and user_id = '00000000-0000-0000-0000-0000000000a3'),
    'manual: the entry is gone';
  select payload into v_payload from realtime.messages
   where topic = 'attendance:' || v_live and event = 'count'
   order by inserted_at desc, id desc limit 1;
  assert (v_payload ->> 'count')::int = 1, 'manual: removing broadcasts the new live count';
  begin
    perform public.owner_remove_attendance(v_live, '00000000-0000-0000-0000-0000000000a3');
    raise exception 'FAIL manual: removed an entry that isn''t there';
  exception when no_data_found then null; end;

  -- The table itself: no insert or update, and the officer delete skips manual entries.
  begin
    insert into public.attendance (event_id, user_id, is_manual) values (v_live, '00000000-0000-0000-0000-0000000000a3', true);
    raise exception 'FAIL manual: owner inserted attendance directly';
  exception when insufficient_privilege then null; end;
  begin
    update public.attendance set is_manual = true where event_id = v_live;
    raise exception 'FAIL manual: owner updated attendance directly';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.attendance where event_id = v_ended and user_id = '00000000-0000-0000-0000-0000000000a3';
    raise exception 'FAIL manual: owner deleted attendance directly';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Officer: can't add or remove manual entries (or delete them directly); real check-ins as before.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000a2","email":"manualofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_live uuid := current_setting('test.m_live')::uuid;
  v_ended uuid := current_setting('test.m_ended')::uuid;
  v_rows int;
begin
  assert (select count(*) from public.attendance where event_id = v_ended and is_manual) = 2,
    'manual: officers see manual entries';
  begin
    perform public.owner_add_attendance(v_live, '00000000-0000-0000-0000-0000000000a3');
    raise exception 'FAIL manual: officer added attendance';
  exception when insufficient_privilege then null; end;
  begin
    perform public.owner_remove_attendance(v_ended, '00000000-0000-0000-0000-0000000000a3');
    raise exception 'FAIL manual: officer removed a manual entry';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.attendance where event_id = v_ended and user_id = '00000000-0000-0000-0000-0000000000a3';
    raise exception 'FAIL manual: officer deleted a manual entry directly';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.attendance where event_id = v_live and user_id = '00000000-0000-0000-0000-0000000000a4';
    raise exception 'FAIL manual: officer deleted a real check-in directly';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
select private.remove_attendance(current_setting('test.m_live')::uuid, '00000000-0000-0000-0000-0000000000a4', 'manual_entry_removed', null);

-- Member: can't add or remove, not even for themselves; sees their own manual entry.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000a3","email":"manuala@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  begin
    perform public.owner_add_attendance(current_setting('test.m_live')::uuid, '00000000-0000-0000-0000-0000000000a3');
    raise exception 'FAIL manual: member added attendance';
  exception when insufficient_privilege then null; end;
  begin
    perform public.owner_remove_attendance(current_setting('test.m_ended')::uuid, '00000000-0000-0000-0000-0000000000a3');
    raise exception 'FAIL manual: member removed attendance';
  exception when insufficient_privilege then null; end;
  assert (select count(*) from public.attendance where user_id = auth.uid()) = 1
     and (select count(*) from public.attendance) = 1,
    'manual: the member sees their manual entry (their own rows only)';
end $$;
reset role;

-- Signed out: no access to either function.
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
do $$ begin
  begin
    perform public.owner_add_attendance(current_setting('test.m_live')::uuid, '00000000-0000-0000-0000-0000000000a3');
    raise exception 'FAIL manual: anon added attendance';
  exception when insufficient_privilege then null; end;
  begin
    perform public.owner_remove_attendance(current_setting('test.m_ended')::uuid, '00000000-0000-0000-0000-0000000000a3');
    raise exception 'FAIL manual: anon removed attendance';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- A non-umich JWT for the owner's account is refused too (is_owner needs umich.edu).
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000a1","email":"manualowner@gmail.com","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  begin
    perform public.owner_add_attendance(current_setting('test.m_live')::uuid, '00000000-0000-0000-0000-0000000000a3');
    raise exception 'FAIL manual: owner id with a non-umich email added attendance';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Raffle: a manual entry is eligible like a check-in (officers still aren't).
do $$ begin
  assert '00000000-0000-0000-0000-0000000000a3'::uuid in (select user_id from private.raffle_eligible(current_setting('test.m_ended')::uuid, false, false, false)),
    'manual: a manual entry is in the raffle';
  assert '00000000-0000-0000-0000-0000000000a2'::uuid not in (select user_id from private.raffle_eligible(current_setting('test.m_ended')::uuid, false, false, false)),
    'manual: an officer added by hand still isn''t in the raffle';
  assert (select total_attendance from public.member_attendance where id = '00000000-0000-0000-0000-0000000000a3') = 1,
    'manual: a manual entry counts in the members view';
end $$;

-- Analytics, March 2002 (nothing else that early or late in time): a4 checks in
-- at X 18:05 and Y 18:10; a3 is added by hand to X (today) and checks in to Y at 18:20.
do $$
declare v_x uuid; v_y uuid;
begin
  insert into public.events (title, starts_at, ends_at, category)
  values ('Manual X', '2002-03-10 18:00-05', '2002-03-10 20:00-05', 'game_night') returning id into v_x;
  insert into public.events (title, starts_at, ends_at, category)
  values ('Manual Y', '2002-03-20 18:00-05', '2002-03-20 20:00-05', 'game_night') returning id into v_y;
  insert into public.attendance (event_id, user_id, checked_in_at, is_manual, added_by) values
    (v_x, '00000000-0000-0000-0000-0000000000a4', '2002-03-10 18:05-05', false, null),
    (v_y, '00000000-0000-0000-0000-0000000000a4', '2002-03-20 18:10-05', false, null),
    (v_x, '00000000-0000-0000-0000-0000000000a3', now(), true, '00000000-0000-0000-0000-0000000000a1'),
    (v_y, '00000000-0000-0000-0000-0000000000a3', '2002-03-20 18:20-05', false, null);
end $$;

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000a2","email":"manualofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare r jsonb; t jsonb;
begin
  r := public.officer_analytics('2002-03-01 00:00-05', '2002-04-01 00:00-05');
  assert (r->'events'->0->>'checkins')::int = 2 and (r->'events'->0->>'first_timers')::int = 2,
    'manual analytics: the manual entry counts as a check-in and as a first time at X';
  assert (r->'events'->1->>'checkins')::int = 2 and (r->'events'->1->>'first_timers')::int = 0,
    'manual analytics: Y is nobody''s first event (the manual entry counts at X''s start)';
  assert (r->'returning'->>'two_plus')::int = 2, 'manual analytics: both came to two events';
  t := r->'timing';
  assert (t->>'before_start')::int + (t->>'min_0_10')::int + (t->>'min_10_20')::int + (t->>'min_20_30')::int
       + (t->>'min_30_60')::int + (t->>'min_60_plus')::int = 3,
    'manual analytics: timing counts only the three real check-ins';
  assert (t->>'min_0_10')::int = 1 and (t->>'min_10_20')::int = 1 and (t->>'min_20_30')::int = 1
     and (t->>'min_60_plus')::int = 0
     and (t->>'median')::int = 10, 'manual analytics: timing buckets leave the manual entry out';
end $$;
reset role;

-------------------------------------------------------------------------------
-- Live polls: officers create, open, close, reveal and delete; members checked
-- in to that event vote once; the database checks every pick; votes are
-- anonymous to everyone (who voted and what was picked are separate tables
-- with no grants); results are counts, for officers only; live updates are
-- empty; nothing about a quiz's answer reaches members before the reveal.
-------------------------------------------------------------------------------

-- place_me_on_team(): only yourself, only right after checking in, only with
-- auto-assign on, once. Undone afterwards.
savepoint place_me;
insert into auth.users (id, email, raw_user_meta_data)
select ('00000000-0000-0000-0000-0000000007' || lpad(n::text, 2, '0'))::uuid, 'placeme' || n || '@umich.edu', jsonb_build_object('full_name', 'Place Me' || n)
  from generate_series(10, 13) n;
update public.profiles set is_officer = true where id = '00000000-0000-0000-0000-000000000710';
create function pg_temp.place_as(n int) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', '00000000-0000-0000-0000-0000000007' || n, 'email', 'placeme' || n || '@umich.edu', 'role', 'authenticated')::text, true)
$$;
do $$
declare v_e uuid;
begin
  insert into public.events (title, starts_at, ends_at) values ('Place night', now() - interval '1 hour', now() + interval '1 hour') returning id into v_e;
  perform pg_temp.place_as(10);
  perform public.set_event_team_count(v_e, 2);
  insert into public.attendance (event_id, user_id) select v_e, id from public.profiles where uniqname in ('placeme11', 'placeme12');
  perform pg_temp.place_as(11);
  perform public.place_me_on_team(v_e);
  assert not exists (select 1 from public.event_team_members where event_id = v_e), 'place me: nothing with auto-assign off';
  update public.event_team_settings set auto_assign = true where event_id = v_e;
  perform public.place_me_on_team(v_e);
  perform public.place_me_on_team(v_e);
  assert (select array_agg(user_id) from public.event_team_members where event_id = v_e) = array['00000000-0000-0000-0000-000000000711']::uuid[],
    'place me: only the caller, once';
  update public.attendance set checked_in_at = now() - interval '11 minutes' where event_id = v_e and user_id = '00000000-0000-0000-0000-000000000712';
  perform pg_temp.place_as(12);
  begin perform public.place_me_on_team(v_e);
    raise exception 'FAIL place me: long after checking in';
  exception when insufficient_privilege then null; end;
  perform pg_temp.place_as(13);
  begin perform public.place_me_on_team(v_e);
    raise exception 'FAIL place me: not checked in';
  exception when insufficient_privilege then null; end;
end $$;
-- Auto-assign's own rules, at check-in: a deleted account, an officer (unless
-- officers are included) and anyone past the limits get no team; the
-- attendance is saved every time.
do $$
declare v_e uuid; v_who text;
begin
  insert into public.events (title, starts_at, ends_at) values ('Rules at the door', now() - interval '1 hour', now() + interval '1 hour') returning id into v_e;
  perform pg_temp.place_as(10);
  perform public.set_event_team_count(v_e, 2);
  update public.event_team_settings set auto_assign = true where event_id = v_e;
  update public.event_teams set max_size = 1 where event_id = v_e;
  update public.profiles set deactivated_at = now() where uniqname = 'placeme13';
  foreach v_who in array array['placeme13', 'placeme10', 'placeme11', 'placeme12'] loop
    insert into public.attendance (event_id, user_id) select v_e, id from public.profiles where uniqname = v_who;
  end loop;
  assert (select count(*) from public.attendance where event_id = v_e) = 4, 'auto-assign: every check-in is saved';
  assert (select array_agg(p.uniqname order by p.uniqname) from public.event_team_members m join public.profiles p on p.id = m.user_id where m.event_id = v_e)
       = array['placeme11', 'placeme12'], 'auto-assign: no deleted accounts, no officers';
  -- Both teams are full now; an included officer still doesn't fit.
  update public.event_team_settings set include_officers = true where event_id = v_e;
  perform public.place_me_on_team(v_e);
  assert (select count(*) from public.event_team_members where event_id = v_e) = 2, 'auto-assign: never over a team''s limit';
  update public.event_teams set max_size = 2 where event_id = v_e;
  perform public.place_me_on_team(v_e);
  assert (select count(*) from public.event_team_members where event_id = v_e) = 3, 'auto-assign: officers when included';
  -- A deleted account can't ask for a place either.
  perform pg_temp.place_as(13);
  begin perform public.place_me_on_team(v_e);
    raise exception 'FAIL auto-assign: a deleted account asked for a team';
  exception when insufficient_privilege then null; end;
end $$;
rollback to savepoint place_me;

-- Polls and live questions left open stop with the event: an hour after it
-- ends, or once it's cancelled or archived. Undone afterwards.
savepoint event_is_over;
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-000000000610', 'overofficer@umich.edu', '{"full_name":"Over Officer"}'),
  ('00000000-0000-0000-0000-000000000611', 'overmember@umich.edu', '{"full_name":"Over Member"}');
update public.profiles set is_officer = true where id = '00000000-0000-0000-0000-000000000610';
create function pg_temp.over_as(who text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', case who when 'overofficer' then '00000000-0000-0000-0000-000000000610' else '00000000-0000-0000-0000-000000000611' end,
                      'email', who || '@umich.edu', 'role', 'authenticated')::text, true)
$$;
do $$
declare v_e uuid; v_p uuid; v_q uuid; v_o uuid; v_what text;
begin
  insert into public.events (title, starts_at, ends_at) values ('Over night', now() - interval '3 hours', now() + interval '1 hour') returning id into v_e;
  insert into public.attendance (event_id, user_id) values (v_e, '00000000-0000-0000-0000-000000000611');
  perform pg_temp.over_as('overofficer');
  v_p := public.create_event_poll(v_e, 'Left open?', 'single', array['A', 'B']);
  perform public.open_event_poll(v_p);
  v_q := public.ask_event_question(v_e, 'Left open too?');
  select id into v_o from public.event_poll_options where poll_id = v_p and position = 1;
  perform pg_temp.over_as('overmember');
  update public.events set ends_at = now() - interval '59 minutes' where id = v_e;
  assert exists (select 1 from public.my_open_polls()) and exists (select 1 from public.my_open_questions()), 'event over: still on for the first hour';
  foreach v_what in array array['ended', 'cancelled', 'archived'] loop
    if v_what = 'ended' then
      update public.events set ends_at = now() - interval '61 minutes' where id = v_e;
    else
      update public.events set ends_at = now() + interval '1 hour', state = v_what where id = v_e;
    end if;
    perform pg_temp.over_as('overmember');
    assert not exists (select 1 from public.my_open_polls()) and not exists (select 1 from public.my_open_questions()), 'event over: nothing pops up, ' || v_what;
    begin perform public.vote_event_poll(v_p, array[v_o]);
      raise exception 'FAIL event over: vote taken';
    exception when raise_exception then assert sqlerrm = 'This poll is closed', sqlerrm; end;
    begin perform public.answer_event_question(v_q, 'Late');
      raise exception 'FAIL event over: answer taken';
    exception when raise_exception then assert sqlerrm = 'This question is closed', sqlerrm; end;
    perform pg_temp.over_as('overofficer');
    begin perform public.open_event_poll(public.create_event_poll(v_e, 'New?', 'single', array['A', 'B']));
      raise exception 'FAIL event over: poll opened';
    exception when raise_exception then assert sqlerrm like 'This event is over%', sqlerrm; end;
    begin perform public.ask_event_question(v_e, 'New?');
      raise exception 'FAIL event over: question asked';
    exception when raise_exception then assert sqlerrm like 'This event is over%', sqlerrm; end;
  end loop;
end $$;
rollback to savepoint event_is_over;

-- When results show: after voting, from 5 voters; or live if an officer turned
-- that on before voting started. Own members and event; undone afterwards.
savepoint poll_results_rules;
insert into auth.users (id, email, raw_user_meta_data)
select ('00000000-0000-0000-0000-0000000008' || lpad(n::text, 2, '0'))::uuid, 'pollrule' || n || '@umich.edu', jsonb_build_object('full_name', 'Rule Voter' || n)
  from generate_series(10, 16) n;
update public.profiles set is_officer = true where id = '00000000-0000-0000-0000-000000000810';
create function pg_temp.poll_as(n int) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', '00000000-0000-0000-0000-0000000008' || n, 'email', 'pollrule' || n || '@umich.edu', 'role', 'authenticated')::text, true)
$$;
do $$
declare v_e uuid; v_p uuid; v_o uuid[]; v_live boolean;
begin
  insert into public.events (title, starts_at, ends_at) values ('Rules night', now() - interval '1 hour', now() + interval '1 hour') returning id into v_e;
  insert into public.attendance (event_id, user_id) select v_e, id from public.profiles where uniqname ~ '^pollrule1[1-6]$';
  foreach v_live in array array[false, true] loop
    perform pg_temp.poll_as(10);
    v_p := public.create_event_poll(v_e, 'Rules?', 'single', array['A', 'B']);
    assert (select not live_results from public.event_polls where id = v_p), 'poll results: live is off by default';
    perform public.set_poll_live_results(v_p, v_live);
    perform public.open_event_poll(v_p);
    select array_agg(id order by position) into v_o from public.event_poll_options where poll_id = v_p;
    if not v_live then
      begin perform public.set_poll_live_results(v_p, true);
        raise exception 'FAIL poll results: live turned on during voting';
      exception when raise_exception then assert sqlerrm not like 'FAIL%', sqlerrm; end;
    end if;
    for n in 11..14 loop
      perform pg_temp.poll_as(n);
      assert (select live_results = v_live from public.my_open_polls()), 'poll results: voters are told if results are live';
      perform public.vote_event_poll(v_p, array[v_o[1]]);
    end loop;
    perform pg_temp.poll_as(10);
    assert (select bool_and(votes is null and voters = 4) from public.event_poll_results(v_p)), 'poll results: 4 voters, no counts';
    perform pg_temp.poll_as(15);
    perform public.vote_event_poll(v_p, array[v_o[2]]);
    perform pg_temp.poll_as(10);
    assert (select array_agg(votes order by option_position) from public.event_poll_results(v_p)) is not distinct from
           (case when v_live then array[4, 1] else array[null, null]::int[] end), 'poll results: 5 voters, counts during voting only if live';
    if v_live then
      perform public.set_poll_live_results(v_p, false);
      assert (select bool_and(votes is null) from public.event_poll_results(v_p)), 'poll results: live turned off during voting hides them';
      begin perform public.set_poll_live_results(v_p, true);
        raise exception 'FAIL poll results: live turned back on';
      exception when raise_exception then assert sqlerrm not like 'FAIL%', sqlerrm; end;
    end if;
    perform public.close_event_poll(v_p);
    assert (select array_agg(votes order by option_position) from public.event_poll_results(v_p)) = array[4, 1], 'poll results: out once closed, with 5 voters';
  end loop;
  -- Closed with no votes: can be changed and re-opened.
  v_p := public.create_event_poll(v_e, 'Nobody?', 'single', array['A', 'B']);
  perform public.open_event_poll(v_p);
  perform public.close_event_poll(v_p);
  perform public.set_poll_live_results(v_p, true);
  perform public.open_event_poll(v_p);
  -- Members can't switch it.
  perform pg_temp.poll_as(11);
  begin perform public.set_poll_live_results(v_p, false);
    raise exception 'FAIL poll results: a member changed a poll';
  exception when insufficient_privilege then null; end;
  assert not has_function_privilege('anon', 'public.set_poll_live_results(uuid, boolean)', 'execute')
     and not has_function_privilege('anon', 'public.my_open_polls()', 'execute')
     and has_function_privilege('authenticated', 'public.my_open_polls()', 'execute'), 'poll results: grants';
end $$;
rollback to savepoint poll_results_rules;

-- Setup (as the test runner): b1 officer; b2, b3, b4 checked in to "Poll
-- night"; b5 checked in to another event only; b6 not checked in anywhere.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000b1', 'pollofficer@umich.edu', '{"full_name":"Polly Officer"}'),
  ('00000000-0000-0000-0000-0000000000b2', 'pollvotera@umich.edu',  '{"full_name":"Ava Voter"}'),
  ('00000000-0000-0000-0000-0000000000b3', 'pollvoterb@umich.edu',  '{"full_name":"Bo Voter"}'),
  ('00000000-0000-0000-0000-0000000000b4', 'pollvoterc@umich.edu',  '{"full_name":"Cy Voter"}'),
  ('00000000-0000-0000-0000-0000000000b5', 'pollelse@umich.edu',    '{"full_name":"Del Elsewhere"}'),
  ('00000000-0000-0000-0000-0000000000b6', 'pollabsent@umich.edu',  '{"full_name":"Eli Absent"}');
insert into auth.identities (user_id, provider, provider_id, identity_data)
select u.id, 'google', u.id::text, u.raw_user_meta_data || jsonb_build_object('email', u.email)
  from auth.users u where not exists (select 1 from auth.identities i where i.user_id = u.id);
update public.profiles set is_officer = true where id = '00000000-0000-0000-0000-0000000000b1';
do $$
declare v_e uuid; v_f uuid;
begin
  insert into public.events (title, starts_at, ends_at) values ('Poll night', now() - interval '1 hour', now() + interval '1 hour') returning id into v_e;
  insert into public.events (title, starts_at, ends_at) values ('Other poll night', now() - interval '1 hour', now() + interval '1 hour') returning id into v_f;
  insert into public.attendance (event_id, user_id) values
    (v_e, '00000000-0000-0000-0000-0000000000b2'),
    (v_e, '00000000-0000-0000-0000-0000000000b3'),
    (v_e, '00000000-0000-0000-0000-0000000000b4'),
    (v_f, '00000000-0000-0000-0000-0000000000b5');
  perform set_config('test.p_event', v_e::text, true);
  perform set_config('test.p_other', v_f::text, true);
end $$;

-- The tables themselves: random ids, no time on votes or voters, no grants.
do $$ begin
  assert (select column_default from information_schema.columns
           where table_schema = 'public' and table_name = 'poll_voters' and column_name = 'id') = 'gen_random_uuid()',
    'polls: voter ids are random UUIDs, not sequential';
  assert not exists (select 1 from information_schema.columns
                      where table_name in ('poll_counts', 'poll_voters') and data_type like 'timestamp%'),
    'polls: counts and voters have no timestamp';
  assert to_regclass('public.poll_votes') is null, 'polls: no row per vote';
  assert (select array_agg(column_name::text order by column_name) from information_schema.columns
           where table_schema = 'private' and table_name = 'poll_counts') = array['option_id', 'poll_id', 'votes'],
    'polls: only a count per option';
  assert (select array_agg(column_name::text order by column_name) from information_schema.columns
           where table_schema = 'public' and table_name = 'poll_voters') = array['id', 'poll_id', 'user_id'],
    'polls: a voter row is only (id, poll, member): no pick';
  assert not has_table_privilege('authenticated', 'private.poll_counts', 'select, insert, update, delete')
     and not has_table_privilege('anon', 'private.poll_counts', 'select, insert, update, delete')
     and not has_table_privilege('service_role', 'private.poll_counts', 'select, insert, update, delete')
     and not has_table_privilege('authenticated', 'public.poll_voters', 'select')
     and not has_table_privilege('anon', 'public.poll_voters', 'select')
     and not has_table_privilege('authenticated', 'public.poll_voters', 'insert'),
    'polls: the API roles have no access to votes or voters';
  assert not has_table_privilege('anon', 'public.event_polls', 'select')
     and not has_table_privilege('anon', 'public.event_poll_options', 'select'),
    'polls: signed-out users have no access to polls';
end $$;

-- Officer: create (every rule), open, one open poll per event.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b1","email":"pollofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_e uuid := current_setting('test.p_event')::uuid;
  v_single uuid; v_multi uuid; v_rating uuid; v_quiz uuid; v_any uuid;
begin
  v_single := public.create_event_poll(v_e, E'  Best   map \t tonight? ', 'single', array[' Obby ', 'Tycoon', 'Horror']);
  assert (select question from public.event_polls where id = v_single) = 'Best map tonight?', 'polls: the question is tidied';
  assert (select status = 'draft' and opened_at is null and closed_at is null from public.event_polls where id = v_single),
    'polls: a new poll is a draft';
  assert (select created_by from public.event_polls where id = v_single) = '00000000-0000-0000-0000-0000000000b1', 'polls: created_by is the officer';
  assert (select array_agg(text order by position) from public.event_poll_options where poll_id = v_single) = array['Obby', 'Tycoon', 'Horror'],
    'polls: options are tidied and kept in order';

  v_multi := public.create_event_poll(v_e, 'Which snacks?', 'multiple', array['Chips', 'Pizza', 'Fruit', 'Cookies'], 2);
  v_any := public.create_event_poll(v_e, 'Any games?', 'multiple', array['A', 'B', 'C']);
  assert (select max_picks from public.event_polls where id = v_any) is null, 'polls: Multiple with no max is any number';
  v_rating := public.create_event_poll(v_e, 'Rate tonight', 'rating');
  assert (select array_agg(text order by position) from public.event_poll_options where poll_id = v_rating)
       = array['1 star', '2 stars', '3 stars', '4 stars', '5 stars'],
    'polls: rating polls get 5 options automatically';
  v_quiz := public.create_event_poll(v_e, 'What year did Roblox launch?', 'quiz', array['2004', '2006', '2010'], null, 2);
  assert (select correct_position from public.event_polls where id = v_quiz) = 2, 'polls: the quiz stores its correct option';

  perform set_config('test.p_single', v_single::text, true);
  perform set_config('test.p_multi', v_multi::text, true);
  perform set_config('test.p_any', v_any::text, true);
  perform set_config('test.p_rating', v_rating::text, true);
  perform set_config('test.p_quiz', v_quiz::text, true);

  -- Every refusal, with a clear message.
  begin perform public.create_event_poll(v_e, '   ', 'single', array['A', 'B']);
    raise exception 'FAIL polls: blank question accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.create_event_poll(v_e, repeat('q', 141), 'single', array['A', 'B']);
    raise exception 'FAIL polls: 141-character question accepted';
  exception when invalid_parameter_value then null; end;
  perform public.create_event_poll(current_setting('test.p_other')::uuid, repeat('q', 140), 'single', array[repeat('o', 60), 'B']); -- limits are fine
  begin perform public.create_event_poll(v_e, 'Q?', 'single', array['A', repeat('o', 61)]);
    raise exception 'FAIL polls: 61-character option accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.create_event_poll(v_e, 'Q?', 'single', array['A', '  ']);
    raise exception 'FAIL polls: blank option accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.create_event_poll(v_e, 'Q?', 'single', array['Only one']);
    raise exception 'FAIL polls: 1 option accepted';
  exception when invalid_parameter_value then
    assert sqlerrm = 'Polls have 2 to 8 options', 'polls: clear message for too few options';
  end;
  begin perform public.create_event_poll(v_e, 'Q?', 'single', array['1','2','3','4','5','6','7','8','9']);
    raise exception 'FAIL polls: 9 options accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.create_event_poll(v_e, 'Q?', 'single', null);
    raise exception 'FAIL polls: no options accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.create_event_poll(v_e, 'Q?', 'single', array['Same', 'same']);
    raise exception 'FAIL polls: duplicate options accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.create_event_poll(v_e, 'Q?', 'ranked', array['A', 'B']);
    raise exception 'FAIL polls: unknown kind accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.create_event_poll(v_e, 'Q?', 'single', array['A', 'B'], 2);
    raise exception 'FAIL polls: max picks on Single choice accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.create_event_poll(v_e, 'Q?', 'multiple', array['A', 'B', 'C'], 1);
    raise exception 'FAIL polls: max picks 1 accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.create_event_poll(v_e, 'Q?', 'multiple', array['A', 'B', 'C'], 4);
    raise exception 'FAIL polls: max picks over the options accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.create_event_poll(v_e, 'Q?', 'rating', array['A', 'B']);
    raise exception 'FAIL polls: rating with options accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.create_event_poll(v_e, 'Q?', 'quiz', array['A', 'B']);
    raise exception 'FAIL polls: quiz without a correct option accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.create_event_poll(v_e, 'Q?', 'quiz', array['A', 'B'], null, 3);
    raise exception 'FAIL polls: quiz with an out-of-range correct option accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.create_event_poll(v_e, 'Q?', 'single', array['A', 'B'], null, 1);
    raise exception 'FAIL polls: a correct option on a non-quiz accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.create_event_poll(gen_random_uuid(), 'Nowhere?', 'single', array['A', 'B']);
    raise exception 'FAIL polls: created at a missing event';
  exception when no_data_found then null; end;

  -- Officers can't write the tables directly, or read votes or voters.
  begin insert into public.event_polls (event_id, question, kind) values (v_e, 'Direct?', 'single');
    raise exception 'FAIL polls: officer inserted a poll directly';
  exception when insufficient_privilege then null; end;
  begin update public.event_polls set status = 'open' where id = v_single;
    raise exception 'FAIL polls: officer opened a poll directly';
  exception when insufficient_privilege then null; end;
  begin insert into public.event_poll_options (poll_id, position, text) values (v_single, 4, 'Sneaky');
    raise exception 'FAIL polls: officer added an option directly';
  exception when insufficient_privilege then null; end;
  begin perform 1 from private.poll_counts;
    raise exception 'FAIL polls: officer read votes';
  exception when insufficient_privilege then null; end;
  begin perform 1 from public.poll_voters;
    raise exception 'FAIL polls: officer read voters';
  exception when insufficient_privilege then null; end;

  -- Reveal: quizzes only, and not drafts.
  begin perform public.reveal_event_poll(v_quiz);
    raise exception 'FAIL polls: revealed a draft quiz';
  exception when raise_exception then assert sqlerrm not like 'FAIL%', sqlerrm; end;
  begin perform public.reveal_event_poll(v_single);
    raise exception 'FAIL polls: revealed a non-quiz';
  exception when raise_exception then assert sqlerrm not like 'FAIL%', sqlerrm; end;

  -- Open: one at a time per event.
  perform public.open_event_poll(v_single);
  assert (select status = 'open' and opened_at is not null from public.event_polls where id = v_single), 'polls: open';
  begin perform public.open_event_poll(v_multi);
    raise exception 'FAIL polls: two open polls at one event';
  exception when raise_exception then
    assert sqlerrm = 'Close the open poll first', 'polls: clear message when one is already open';
  end;
  begin perform public.open_event_poll(v_single);
    raise exception 'FAIL polls: opened an open poll';
  exception when raise_exception then assert sqlerrm not like 'FAIL%', sqlerrm; end;
  -- A question can be open at the same time.
  perform public.ask_event_question(v_e, 'And a question?');
  assert exists (select 1 from public.event_questions q where q.event_id = v_e and q.is_open), 'polls: a question and a poll can both be open';
end $$;
reset role;

-- Checked-in member b2: sees the open poll (never drafts, counts or answers), votes once.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b2","email":"pollvotera@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_single uuid := current_setting('test.p_single')::uuid;
  v_row record;
  v_obby uuid; v_tycoon uuid;
begin
  assert (select count(*) from public.my_open_polls()) = 1, 'polls: members see only the open poll (no drafts)';
  select * into v_row from public.my_open_polls();
  assert v_row.poll_id = v_single and v_row.question = 'Best map tonight?' and v_row.kind = 'single'
     and v_row.event_title = 'Poll night' and not v_row.voted and not v_row.revealed and v_row.correct_option_id is null,
    'polls: a checked-in member sees the open poll';
  assert (select array_agg(o ->> 'text') from jsonb_array_elements(v_row.options) o) = array['Obby', 'Tycoon', 'Horror'],
    'polls: members get the options, in order';
  assert (select bool_and(o - 'id' - 'text' = '{}'::jsonb) from jsonb_array_elements(v_row.options) o),
    'polls: options carry only id and text (no counts, nothing correct)';
  select (o ->> 'id')::uuid into v_obby from jsonb_array_elements(v_row.options) o where o ->> 'text' = 'Obby';
  select (o ->> 'id')::uuid into v_tycoon from jsonb_array_elements(v_row.options) o where o ->> 'text' = 'Tycoon';
  perform set_config('test.p_obby', v_obby::text, true);
  perform set_config('test.p_tycoon', v_tycoon::text, true);

  -- Bad votes.
  begin perform public.vote_event_poll(v_single, array[v_obby, v_tycoon]);
    raise exception 'FAIL polls: two picks on Single choice';
  exception when invalid_parameter_value then
    assert sqlerrm = 'Pick one option', 'polls: clear message for two picks on Single choice';
  end;
  begin perform public.vote_event_poll(v_single, array[]::uuid[]);
    raise exception 'FAIL polls: empty vote';
  exception when invalid_parameter_value then null; end;
  begin perform public.vote_event_poll(v_single, null);
    raise exception 'FAIL polls: null vote';
  exception when invalid_parameter_value then null; end;
  begin perform public.vote_event_poll(v_single, array[v_obby, null]);
    raise exception 'FAIL polls: null pick';
  exception when invalid_parameter_value then null; end;
  begin perform public.vote_event_poll(v_single, array[v_obby, v_obby]);
    raise exception 'FAIL polls: the same pick twice';
  exception when invalid_parameter_value then null; end;
  begin perform public.vote_event_poll(v_single, array[gen_random_uuid()]);
    raise exception 'FAIL polls: a made-up option';
  exception when invalid_parameter_value then null; end;
  begin
    -- An option from another poll at the same event (the rating's "5 stars").
    perform public.vote_event_poll(v_single, array[(select o.id from public.event_poll_options o
                                                     where o.poll_id = current_setting('test.p_rating')::uuid and o.position = 5)]);
    raise exception 'FAIL polls: an option from another poll';
  exception when invalid_parameter_value then
    assert sqlerrm = 'Pick from this poll''s options', 'polls: clear message for an option from another poll';
  end;
  begin perform public.vote_event_poll(current_setting('test.p_multi')::uuid, array[v_obby]);
    raise exception 'FAIL polls: voted in a draft';
  exception when raise_exception then assert sqlerrm not like 'FAIL%', sqlerrm; end;
  assert not (select voted from public.my_open_polls()), 'polls: refused votes leave nothing behind';

  perform public.vote_event_poll(v_single, array[v_obby]);
  assert (select voted from public.my_open_polls()), 'polls: voted is true after voting';
  begin perform public.vote_event_poll(v_single, array[v_tycoon]);
    raise exception 'FAIL polls: second vote accepted';
  exception when raise_exception then
    assert sqlerrm = 'You already voted in this poll', 'polls: clear message for a second vote';
  end;

  -- No results, counts, tables or officer actions for members.
  assert not exists (select 1 from public.event_polls), 'polls: members read no poll rows';
  assert not exists (select 1 from public.event_poll_options), 'polls: members read no option rows';
  begin perform 1 from private.poll_counts;
    raise exception 'FAIL polls: member read votes';
  exception when insufficient_privilege then null; end;
  begin perform 1 from public.poll_voters;
    raise exception 'FAIL polls: member read voters';
  exception when insufficient_privilege then null; end;
  begin insert into public.poll_voters (poll_id, user_id) values (v_single, auth.uid());
    raise exception 'FAIL polls: member inserted a voter row directly';
  exception when insufficient_privilege then null; end;
  begin insert into private.poll_counts (poll_id, option_id, votes) values (v_single, v_tycoon, 9);
    raise exception 'FAIL polls: member inserted a vote directly';
  exception when insufficient_privilege then null; end;
  begin perform public.event_poll_results(v_single);
    raise exception 'FAIL polls: member read results';
  exception when insufficient_privilege then null; end;
  begin perform public.create_event_poll(current_setting('test.p_event')::uuid, 'Mine?', 'single', array['A', 'B']);
    raise exception 'FAIL polls: member created a poll';
  exception when insufficient_privilege then null; end;
  begin perform public.open_event_poll(current_setting('test.p_multi')::uuid);
    raise exception 'FAIL polls: member opened a poll';
  exception when insufficient_privilege then null; end;
  begin perform public.close_event_poll(v_single);
    raise exception 'FAIL polls: member closed a poll';
  exception when insufficient_privilege then null; end;
  begin perform public.delete_event_poll(v_single);
    raise exception 'FAIL polls: member deleted a poll';
  exception when insufficient_privilege then null; end;
  begin perform public.reveal_event_poll(current_setting('test.p_quiz')::uuid);
    raise exception 'FAIL polls: member revealed a quiz';
  exception when insufficient_privilege then null; end;

  perform set_config('realtime.topic', 'poll:' || current_setting('test.p_event'), true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) >= 1,
    'polls: checked-in members receive poll changes';
  perform set_config('realtime.topic', 'poll-results:' || current_setting('test.p_event'), true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) = 0,
    'polls: members cannot listen to results changes';
  perform set_config('realtime.topic', 'poll:' || current_setting('test.p_other'), true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) = 0,
    'polls: members cannot listen to other events'' polls';
end $$;
reset role;

-- b3 and b4 vote too (Tycoon, Obby).
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b3","email":"pollvoterb@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.vote_event_poll(current_setting('test.p_single')::uuid, array[current_setting('test.p_tycoon')::uuid]);
end $$;
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b4","email":"pollvoterc@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.vote_event_poll(current_setting('test.p_single')::uuid, array[current_setting('test.p_obby')::uuid]);
end $$;
reset role;

-- Members of another event, and members not checked in: nothing.
do $$
declare v_who text;
begin
  foreach v_who in array array['b5:pollelse', 'b6:pollabsent'] loop
    perform set_config('request.jwt.claims', format('{"sub":"00000000-0000-0000-0000-0000000000%s","email":"%s@umich.edu","role":"authenticated"}',
      split_part(v_who, ':', 1), split_part(v_who, ':', 2)), true);
    set local role authenticated;
    assert not exists (select 1 from public.my_open_polls() m where m.event_id = current_setting('test.p_event')::uuid),
      format('polls: %s does not see the poll', v_who);
    begin
      perform public.vote_event_poll(current_setting('test.p_single')::uuid, array[current_setting('test.p_obby')::uuid]);
      raise exception 'FAIL polls: % voted without being checked in', v_who;
    exception when insufficient_privilege then null; end;
    begin
      perform public.vote_event_poll(gen_random_uuid(), array[current_setting('test.p_obby')::uuid]);
      raise exception 'FAIL polls: % voted in a missing poll', v_who;
    exception when insufficient_privilege then null; end;
    perform set_config('realtime.topic', 'poll:' || current_setting('test.p_event'), true);
    assert (select count(*) from realtime.messages where topic = realtime.topic()) = 0,
      format('polls: %s cannot listen to the poll channel', v_who);
    reset role;
  end loop;
end $$;

-- A umich.edu JWT is required: the same member with another email can't vote.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b2","email":"pollvotera@gmail.com","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert not exists (select 1 from public.my_open_polls()), 'polls: non-umich JWTs see nothing';
end $$;
reset role;

-- Signed out: nothing at all.
select set_config('request.jwt.claims', '', true);
set local role anon;
do $$
declare v_p uuid := current_setting('test.p_single')::uuid;
begin
  begin perform 1 from public.event_polls;
    raise exception 'FAIL polls: anon read polls';
  exception when insufficient_privilege then null; end;
  begin perform 1 from public.event_poll_options;
    raise exception 'FAIL polls: anon read options';
  exception when insufficient_privilege then null; end;
  begin perform 1 from private.poll_counts;
    raise exception 'FAIL polls: anon read votes';
  exception when insufficient_privilege then null; end;
  begin perform 1 from public.poll_voters;
    raise exception 'FAIL polls: anon read voters';
  exception when insufficient_privilege then null; end;
  begin perform public.my_open_polls();
    raise exception 'FAIL polls: anon called my_open_polls';
  exception when insufficient_privilege then null; end;
  begin perform public.vote_event_poll(v_p, array[current_setting('test.p_obby')::uuid]);
    raise exception 'FAIL polls: anon voted';
  exception when insufficient_privilege then null; end;
  begin perform public.event_poll_results(v_p);
    raise exception 'FAIL polls: anon read results';
  exception when insufficient_privilege then null; end;
  begin perform public.create_event_poll(current_setting('test.p_event')::uuid, 'Anon?', 'single', array['A', 'B']);
    raise exception 'FAIL polls: anon created a poll';
  exception when insufficient_privilege then null; end;
  begin perform public.open_event_poll(v_p);
    raise exception 'FAIL polls: anon opened a poll';
  exception when insufficient_privilege then null; end;
  begin perform public.close_event_poll(v_p);
    raise exception 'FAIL polls: anon closed a poll';
  exception when insufficient_privilege then null; end;
  begin perform public.reveal_event_poll(v_p);
    raise exception 'FAIL polls: anon revealed a poll';
  exception when insufficient_privilege then null; end;
  begin perform public.delete_event_poll(v_p);
    raise exception 'FAIL polls: anon deleted a poll';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Nothing in the API ever says who voted or who picked what, and live
-- messages are empty.
do $$ begin
  assert not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname ~ 'poll'
       and (pg_get_function_result(p.oid) ilike '%user_id%' or pg_get_function_result(p.oid) ilike '%voter_id%')
  ), 'polls: no public function returns a voter';
  assert not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name <> 'poll_voters'
       and table_name in (select table_name from information_schema.columns where table_schema = 'public' and column_name = 'option_id')
       and column_name = 'user_id'
  ), 'polls: no table or view has both a voter and a pick';
  assert pg_get_function_result('public.my_open_polls()'::regprocedure) !~* 'votes|voters|count|percent|correct_position|is_correct',
    'polls: members'' function returns no counts and no correct flag';
  assert not exists (
    select 1 from realtime.messages
     where (topic like 'poll:%' or topic like 'poll-results:%') and (payload - 'id') <> '{}'::jsonb
  ), 'polls: live messages are empty';
  -- [regression:vote-lock] like answers (L6): voting locks the poll row before it checks it's open.
  assert pg_get_functiondef('public.vote_event_poll(uuid, uuid[])'::regprocedure)
       ~* 'from public\.event_polls where id = p_poll_id for (share|update);',
    'polls: voting locks the poll row while it checks it''s open';
end $$;

-- Officer: results (counts only), live updates, Multiple and Rating limits.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b1","email":"pollofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_e uuid := current_setting('test.p_event')::uuid;
  v_single uuid := current_setting('test.p_single')::uuid;
begin
  assert (select array_agg(r.option_text order by r.option_position) from public.event_poll_results(v_single) r) = array['Obby', 'Tycoon', 'Horror']
     and (select bool_and(r.votes is null) from public.event_poll_results(v_single) r),
    'polls: no counts while voting is open';
  assert (select bool_and(r.voters = 3) from public.event_poll_results(v_single) r), 'polls: officers get the number of voters';
  assert (select bool_and(not r.is_correct) from public.event_poll_results(v_single) r), 'polls: non-quiz options are never "correct"';
  assert pg_get_function_result('public.event_poll_results(uuid)'::regprocedure)
       = 'TABLE(option_id uuid, option_position integer, option_text text, votes integer, voters integer, is_correct boolean)',
    'polls: results are counts only (no voters'' ids, no times)';
  perform set_config('realtime.topic', 'poll-results:' || v_e, true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) >= 3, 'polls: officers receive a results change per vote';

  perform public.close_event_poll(v_single);
  assert (select status = 'closed' and closed_at is not null from public.event_polls where id = v_single), 'polls: close';
  begin perform public.close_event_poll(v_single);
    raise exception 'FAIL polls: closed a poll twice';
  exception when no_data_found then null; end;
  assert (select bool_and(r.votes is null and r.voters = 3) from public.event_poll_results(v_single) r), 'polls: closed with under 5 voters: still no counts';
  perform public.open_event_poll(current_setting('test.p_multi')::uuid);
end $$;
reset role;
do $$ begin
  assert (select array_agg(o.text || '=' || (select c.votes from private.poll_counts c where c.option_id = o.id) order by o.position)
            from public.event_poll_options o where o.poll_id = current_setting('test.p_single')::uuid)
       = array['Obby=2', 'Tycoon=1', 'Horror=0'], 'polls: closed polls keep their votes';
  -- Every option's row is rewritten by every vote, so the last one can't be told from the rows.
  assert (select count(*) = 3 and count(distinct c.xmin::text) = 1 from private.poll_counts c
           where c.poll_id = current_setting('test.p_single')::uuid), 'polls: the counts don''t show which one changed last';
end $$;

-- After Close: gone for members and refuses votes. Multiple choice: 1 to max picks.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b3","email":"pollvoterb@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_multi uuid := current_setting('test.p_multi')::uuid;
  v_ids uuid[];
begin
  assert (select array_agg(m.poll_id) from public.my_open_polls() m) = array[v_multi], 'polls: a closed poll is gone from the popup';
  begin perform public.vote_event_poll(current_setting('test.p_single')::uuid, array[current_setting('test.p_obby')::uuid]);
    raise exception 'FAIL polls: voted in a closed poll';
  exception when raise_exception then
    assert sqlerrm = 'This poll is closed', 'polls: clear message for a closed poll';
  end;
  select array_agg((o ->> 'id')::uuid order by o ->> 'text') into v_ids
    from public.my_open_polls() m, jsonb_array_elements(m.options) o;
  assert (select max_picks from public.my_open_polls()) = 2, 'polls: members get max picks';
  begin perform public.vote_event_poll(v_multi, v_ids[1:3]);
    raise exception 'FAIL polls: 3 picks over a max of 2';
  exception when invalid_parameter_value then
    assert sqlerrm = 'Pick up to 2 options', 'polls: clear message for too many picks';
  end;
  perform public.vote_event_poll(v_multi, v_ids[1:2]);
  assert (select voted from public.my_open_polls()), 'polls: two picks on Multiple choice (max 2)';
end $$;
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b4","email":"pollvoterc@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.vote_event_poll(current_setting('test.p_multi')::uuid,
    array[(select (o ->> 'id')::uuid from public.my_open_polls() m, jsonb_array_elements(m.options) o where o ->> 'text' = 'Chips')]);
  assert (select voted from public.my_open_polls()), 'polls: one pick on Multiple choice';
end $$;
reset role;

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b1","email":"pollofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select bool_and(r.voters = 2) from public.event_poll_results(current_setting('test.p_multi')::uuid) r),
    'polls: Multiple choice counts voters once';
  perform public.close_event_poll(current_setting('test.p_multi')::uuid);
  perform public.open_event_poll(current_setting('test.p_any')::uuid);
end $$;
reset role;

-- Multiple with no max: every option; Rating: exactly one star.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b2","email":"pollvotera@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.vote_event_poll(current_setting('test.p_any')::uuid,
    (select array_agg((o ->> 'id')::uuid) from public.my_open_polls() m, jsonb_array_elements(m.options) o));
  assert (select voted from public.my_open_polls()), 'polls: Multiple with no max takes every option';
end $$;
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b1","email":"pollofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.close_event_poll(current_setting('test.p_any')::uuid);
  perform public.open_event_poll(current_setting('test.p_rating')::uuid);
end $$;
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b2","email":"pollvotera@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_stars uuid[];
begin
  select array_agg((o ->> 'id')::uuid order by o ->> 'text') into v_stars
    from public.my_open_polls() m, jsonb_array_elements(m.options) o;
  assert (select kind from public.my_open_polls()) = 'rating', 'polls: members see the rating poll';
  begin perform public.vote_event_poll(current_setting('test.p_rating')::uuid, v_stars[4:5]);
    raise exception 'FAIL polls: two ratings';
  exception when invalid_parameter_value then null; end;
  perform public.vote_event_poll(current_setting('test.p_rating')::uuid, v_stars[4:4]); -- 4 stars
end $$;
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b1","email":"pollofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.close_event_poll(current_setting('test.p_rating')::uuid);
  perform public.open_event_poll(current_setting('test.p_quiz')::uuid);
end $$;
reset role;

do $$ begin
  assert (select sum(votes) from private.poll_counts where poll_id = current_setting('test.p_multi')::uuid) = 3, 'polls: Multiple choice keeps every pick';
  assert (select array_agg(o.position::int) from private.poll_counts v join public.event_poll_options o on o.id = v.option_id
           where v.poll_id = current_setting('test.p_rating')::uuid and v.votes = 1) = array[4], 'polls: a rating counts one star';
end $$;

-- Quiz: before the reveal nothing about the answer reaches members.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b2","email":"pollvotera@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_row record; v_2006 uuid;
begin
  select * into v_row from public.my_open_polls();
  assert v_row.kind = 'quiz' and not v_row.revealed and v_row.correct_option_id is null,
    'polls: no correct option before the reveal';
  assert (select bool_and(o - 'id' - 'text' = '{}'::jsonb) from jsonb_array_elements(v_row.options) o),
    'polls: quiz options carry nothing about the answer';
  select (o ->> 'id')::uuid into v_2006 from jsonb_array_elements(v_row.options) o where o ->> 'text' = '2006';
  perform set_config('test.p_2006', v_2006::text, true);
  perform public.vote_event_poll(current_setting('test.p_quiz')::uuid, array[v_2006]);
  assert (select correct_option_id is null from public.my_open_polls()), 'polls: still nothing after voting, before the reveal';
end $$;
reset role;

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b1","email":"pollofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_q uuid := current_setting('test.p_quiz')::uuid; v_before int;
begin
  assert (select array_agg(r.is_correct order by r.option_position) from public.event_poll_results(v_q) r) = array[false, true, false],
    'polls: officers see which option is correct';
  perform set_config('realtime.topic', 'poll:' || current_setting('test.p_event'), true);
  v_before := (select count(*) from realtime.messages where topic = realtime.topic());
  perform public.reveal_event_poll(v_q);
  assert (select revealed_at is not null and status = 'open' from public.event_polls where id = v_q), 'polls: reveal (the quiz stays open)';
  assert (select count(*) from realtime.messages where topic = realtime.topic()) > v_before, 'polls: revealing tells the popup';
  begin perform public.reveal_event_poll(v_q);
    raise exception 'FAIL polls: revealed twice';
  exception when raise_exception then assert sqlerrm not like 'FAIL%', sqlerrm; end;
end $$;
reset role;

-- After the reveal: voters get the correct option; nobody can vote; others see nothing.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b2","email":"pollvotera@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select revealed and correct_option_id = current_setting('test.p_2006')::uuid from public.my_open_polls()),
    'polls: a voter gets the correct option after the reveal';
end $$;
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b3","email":"pollvoterb@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert not exists (select 1 from public.my_open_polls()), 'polls: a revealed quiz is gone for members who didn''t vote';
  begin perform public.vote_event_poll(current_setting('test.p_quiz')::uuid, array[current_setting('test.p_2006')::uuid]);
    raise exception 'FAIL polls: voted after the reveal';
  exception when raise_exception then assert sqlerrm not like 'FAIL%', sqlerrm; end;
end $$;
reset role;

-- Close, then re-open: a revealed quiz can't be, nor a closed poll with votes.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b1","email":"pollofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform public.close_event_poll(current_setting('test.p_quiz')::uuid);
  begin perform public.open_event_poll(current_setting('test.p_quiz')::uuid);
    raise exception 'FAIL polls: re-opened a revealed quiz';
  exception when raise_exception then assert sqlerrm not like 'FAIL%', sqlerrm; end;
  begin perform public.open_event_poll(current_setting('test.p_single')::uuid);
    raise exception 'FAIL polls: re-opened a poll with votes';
  exception when raise_exception then
    assert sqlerrm = 'This poll already has votes. Create a new one to ask again', sqlerrm;
  end;
end $$;
reset role;
-- Closed right after the reveal: its voters still get the answer, for 5 minutes.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b3","email":"pollvoterb@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert not exists (select 1 from public.my_open_polls()), 'polls: the grace period is only for people who voted';
end $$;
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b2","email":"pollvotera@umich.edu","role":"authenticated"}', true);
do $$ begin
  assert (select revealed and correct_option_id = current_setting('test.p_2006')::uuid from public.my_open_polls()),
    'polls: a voter still gets the answer after a quick close';
  begin perform public.vote_event_poll(current_setting('test.p_quiz')::uuid, array[current_setting('test.p_2006')::uuid]);
    raise exception 'FAIL polls: voted in the grace period';
  exception when raise_exception then assert sqlerrm = 'This poll is closed', sqlerrm; end;
  update public.event_polls set revealed_at = now() - interval '6 minutes' where id = current_setting('test.p_quiz')::uuid;
  assert not exists (select 1 from public.my_open_polls()), 'polls: gone 5 minutes after the reveal';
end $$;
-- One that was re-opened before that rule: still one vote each.
update public.event_polls set status = 'open', closed_at = null where id = current_setting('test.p_single')::uuid;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b2","email":"pollvotera@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select voted from public.my_open_polls()), 'polls: a re-opened poll remembers who voted';
  begin perform public.vote_event_poll(current_setting('test.p_single')::uuid, array[current_setting('test.p_tycoon')::uuid]);
    raise exception 'FAIL polls: voted twice after a re-open';
  exception when raise_exception then assert sqlerrm not like 'FAIL%', sqlerrm; end;
end $$;
reset role;

-- A member's account deleted: the vote and the voter count stay, with no voter.
alter table public.attendance disable trigger attendance_protect; -- they attended, so this is refused otherwise
delete from auth.users where id = '00000000-0000-0000-0000-0000000000b3';
alter table public.attendance enable trigger attendance_protect;
do $$ begin
  assert (select count(*) from public.poll_voters where poll_id = current_setting('test.p_single')::uuid) = 3
     and exists (select 1 from public.poll_voters where poll_id = current_setting('test.p_single')::uuid and user_id is null),
    'polls: votes stay (anonymous) when a member is deleted';
end $$;

-- Delete: officers only; options, votes and voters go with it; the popup clears live.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b1","email":"pollofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_p uuid := current_setting('test.p_single')::uuid; v_before int;
begin
  begin delete from public.event_polls where id = v_p;
    raise exception 'FAIL polls: officer deleted a poll directly';
  exception when insufficient_privilege then null; end;
  perform set_config('realtime.topic', 'poll:' || current_setting('test.p_event'), true);
  v_before := (select count(*) from realtime.messages where topic = realtime.topic());
  perform public.delete_event_poll(v_p);
  assert not exists (select 1 from public.event_polls where id = v_p), 'polls: officer deletes the open poll';
  assert (select count(*) from realtime.messages where topic = realtime.topic()) > v_before, 'polls: deleting tells the popup';
  assert not exists (select 1 from public.event_poll_results(v_p)), 'polls: no results afterwards';
  begin perform public.delete_event_poll(v_p);
    raise exception 'FAIL polls: deleted a poll twice';
  exception when no_data_found then null; end;
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from public.event_poll_options where poll_id = current_setting('test.p_single')::uuid)
     and not exists (select 1 from private.poll_counts where poll_id = current_setting('test.p_single')::uuid)
     and not exists (select 1 from public.poll_voters where poll_id = current_setting('test.p_single')::uuid),
    'polls: deleting a poll deletes its options, votes and voters';
  assert not exists (
    select 1 from realtime.messages
     where (topic like 'poll:%' or topic like 'poll-results:%') and (payload - 'id') <> '{}'::jsonb
  ), 'polls: every live message was empty';
end $$;

-------------------------------------------------------------------------------
-- Event teams: officers manage (count, names, links, random assignment,
-- newcomers, moves, lock); only the owner adds someone who isn't checked in;
-- members see ONLY their own team (name, color, teammates as "First L.", the
-- link only while the event is live), never another team's link or members;
-- assignment is balanced and uses secure randomness; the auto-assign trigger
-- never blocks or fails a check-in; live updates are empty.
-------------------------------------------------------------------------------

-- Setup (as the test runner): e1 owner, e2 officer, e3–ec ten members checked
-- in to "Team night", ed not checked in (the owner adds them), ee checked in
-- to another event only, ef and f1 walk-ins who check in with the code.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000007e1', 'teamowner@umich.edu',   '{"full_name":"Tess Owner"}'),
  ('00000000-0000-0000-0000-0000000007e2', 'teamofficer@umich.edu', '{"full_name":"Theo Officer"}'),
  ('00000000-0000-0000-0000-0000000007e3', 'teama@umich.edu', '{"full_name":"Ann Alpha"}'),
  ('00000000-0000-0000-0000-0000000007e4', 'teamb@umich.edu', '{"full_name":"Ben Bravo"}'),
  ('00000000-0000-0000-0000-0000000007e5', 'teamc@umich.edu', '{"full_name":"Cal Charlie"}'),
  ('00000000-0000-0000-0000-0000000007e6', 'teamd@umich.edu', '{"full_name":"Dee Delta"}'),
  ('00000000-0000-0000-0000-0000000007e7', 'teame@umich.edu', '{"full_name":"Eve Echo"}'),
  ('00000000-0000-0000-0000-0000000007e8', 'teamf@umich.edu', '{"full_name":"Fay Foxtrot"}'),
  ('00000000-0000-0000-0000-0000000007e9', 'teamg@umich.edu', '{"full_name":"Gus Golf"}'),
  ('00000000-0000-0000-0000-0000000007ea', 'teamh@umich.edu', '{"full_name":"Hal Hotel"}'),
  ('00000000-0000-0000-0000-0000000007eb', 'teami@umich.edu', '{"full_name":"Ivy India"}'),
  ('00000000-0000-0000-0000-0000000007ec', 'teamj@umich.edu', '{"full_name":"Jo Juliet"}'),
  ('00000000-0000-0000-0000-0000000007ed', 'teamlate@umich.edu',  '{"full_name":"Lou Late"}'),
  ('00000000-0000-0000-0000-0000000007ee', 'teamother@umich.edu', '{"full_name":"Oli Other"}'),
  ('00000000-0000-0000-0000-0000000007ef', 'teamwalkin@umich.edu','{"full_name":"Wes Walkin"}'),
  ('00000000-0000-0000-0000-0000000007f1', 'teamwalkin2@umich.edu','{"full_name":"Wren Walkin"}');
insert into auth.identities (user_id, provider, provider_id, identity_data)
select u.id, 'google', u.id::text, u.raw_user_meta_data || jsonb_build_object('email', u.email)
  from auth.users u where not exists (select 1 from auth.identities i where i.user_id = u.id);
update public.profiles set is_officer = true, is_owner = true where id = '00000000-0000-0000-0000-0000000007e1';
update public.profiles set is_officer = true where id = '00000000-0000-0000-0000-0000000007e2';

do $$
declare v_e uuid; v_o uuid; v_f uuid;
begin
  insert into public.events (title, starts_at, ends_at, checkin_open)
  values ('Team night', now() - interval '1 hour', now() + interval '1 hour', true) returning id into v_e;
  insert into public.events (title, starts_at, ends_at, checkin_open)
  values ('Other team night', now() - interval '1 hour', now() + interval '1 hour', true) returning id into v_o;
  insert into public.events (title, starts_at, ends_at)
  values ('Future team night', now() + interval '1 day', now() + interval '1 day 2 hours') returning id into v_f;
  insert into public.attendance (event_id, user_id)
  select v_e, ('00000000-0000-0000-0000-0000000007' || x)::uuid
    from unnest(array['e2', 'e3', 'e4', 'e5', 'e6', 'e7', 'e8', 'e9', 'ea', 'eb', 'ec']) as x;
  insert into public.attendance (event_id, user_id) values
    (v_o, '00000000-0000-0000-0000-0000000007ee'),
    (v_o, '00000000-0000-0000-0000-0000000007e2'),
    (v_f, '00000000-0000-0000-0000-0000000007e3');
  perform set_config('test.t_event', v_e::text, true);
  perform set_config('test.t_other', v_o::text, true);
  perform set_config('test.t_future', v_f::text, true);
  perform set_config('test.t_code', (select code from public.event_codes where event_id = v_e), true);
end $$;

-- Secure randomness: the same as the raffle, never random() or uuids.
do $$
declare v_counts int[] := array[0, 0]; v uuid[]; i int;
begin
  assert pg_get_functiondef('private.secure_shuffle(uuid[])'::regprocedure) ~ 'private\.secure_random_below',
    'teams: secure_shuffle draws with secure_random_below';
  assert pg_get_functiondef('public.shuffle_event_teams(uuid)'::regprocedure) ~ 'private\.secure_shuffle',
    'teams: shuffle_event_teams orders people and teams with secure_shuffle';
  assert pg_get_functiondef('private.assign_to_smallest_team(uuid, uuid)'::regprocedure) ~ 'private\.secure_random_below',
    'teams: a tie for the smallest team is broken with secure_random_below';
  assert pg_get_functiondef('public.shuffle_event_teams(uuid)'::regprocedure) !~* '[^_]random\(|gen_random_uuid'
     and pg_get_functiondef('private.secure_shuffle(uuid[])'::regprocedure) !~* '[^_]random\(|gen_random_uuid'
     and pg_get_functiondef('private.assign_to_smallest_team(uuid, uuid)'::regprocedure) !~* '[^_]random\(|gen_random_uuid',
    'teams: no random() or gen_random_uuid() in the assignment';
  -- A shuffle is a permutation, and the first place is roughly uniform.
  for i in 1..2000 loop
    v := private.secure_shuffle(array['00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002']::uuid[]);
    assert cardinality(v) = 2 and v @> array['00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002']::uuid[],
      'teams: secure_shuffle keeps every item';
    v_counts[(v[1] = '00000000-0000-0000-0000-000000000001')::int + 1] := v_counts[(v[1] = '00000000-0000-0000-0000-000000000001')::int + 1] + 1;
  end loop;
  assert v_counts[1] between 850 and 1150, format('teams: secure_shuffle is roughly uniform: %s', v_counts);
  assert private.secure_shuffle('{}') = '{}' and private.secure_shuffle(null) = '{}', 'teams: shuffling nothing';
end $$;

-- No grants on the tables, for anyone.
do $$ begin
  assert not has_table_privilege('authenticated', 'public.event_teams', 'select')
     and not has_table_privilege('authenticated', 'public.event_team_members', 'select')
     and not has_table_privilege('authenticated', 'public.event_team_settings', 'select')
     and not has_table_privilege('anon', 'public.event_teams', 'select')
     and not has_table_privilege('anon', 'public.event_team_members', 'select')
     and not has_table_privilege('authenticated', 'public.event_team_members', 'insert'),
    'teams: no table grants (functions only)';
  assert not has_function_privilege('anon', 'public.my_event_teams()', 'execute')
     and not has_function_privilege('anon', 'public.event_teams_overview(uuid)', 'execute')
     and not has_function_privilege('anon', 'public.shuffle_event_teams(uuid)', 'execute')
     and not has_function_privilege('authenticated', 'private.assign_to_smallest_team(uuid, uuid)', 'execute')
     and not has_function_privilege('authenticated', 'private.secure_shuffle(uuid[])', 'execute'),
    'teams: anon calls nothing; private helpers are not callable';
end $$;

-- A member (not an officer): every officer function is refused.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007e3","email":"teama@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_e uuid := current_setting('test.t_event')::uuid;
begin
  begin perform public.set_event_team_count(v_e, 4); raise exception 'FAIL teams: member set the team count';
  exception when insufficient_privilege then null; end;
  begin perform public.update_event_team_settings(v_e, p_locked => true); raise exception 'FAIL teams: member changed settings';
  exception when insufficient_privilege then null; end;
  begin perform public.shuffle_event_teams(v_e); raise exception 'FAIL teams: member shuffled';
  exception when insufficient_privilege then null; end;
  begin perform public.assign_event_team_newcomers(v_e); raise exception 'FAIL teams: member assigned newcomers';
  exception when insufficient_privilege then null; end;
  begin perform public.move_event_team_member(v_e, '00000000-0000-0000-0000-0000000007e3', null); raise exception 'FAIL teams: member moved someone';
  exception when insufficient_privilege then null; end;
  begin perform public.delete_event_teams(v_e); raise exception 'FAIL teams: member removed teams';
  exception when insufficient_privilege then null; end;
  begin perform public.event_teams_overview(v_e); raise exception 'FAIL teams: member read every team';
  exception when insufficient_privilege then null; end;
  begin perform public.owner_add_to_team(v_e, '00000000-0000-0000-0000-0000000007ed', gen_random_uuid()); raise exception 'FAIL teams: member added to a team';
  exception when insufficient_privilege then null; end;
  begin perform public.rename_event_team(gen_random_uuid(), 'Hackers'); raise exception 'FAIL teams: member renamed a team';
  exception when insufficient_privilege then null; end;
  begin perform public.set_event_team_link(gen_random_uuid(), 'https://www.roblox.com/share?code=x'); raise exception 'FAIL teams: member set a link';
  exception when insufficient_privilege then null; end;
  begin perform count(*) from public.event_teams; raise exception 'FAIL teams: member read event_teams';
  exception when insufficient_privilege then null; end;
  begin perform count(*) from public.event_team_members; raise exception 'FAIL teams: member read event_team_members';
  exception when insufficient_privilege then null; end;
  -- Checked in, no teams yet: a row for the event, with no team.
  assert (select count(*) from public.my_event_teams() where event_id = v_e and team_id is null) = 1,
    'teams: a checked-in member with no team gets the event with no team';
end $$;
reset role;

-- Officer (not the owner): set up, rename, links, settings, shuffle, lock.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007e2","email":"teamofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_e uuid := current_setting('test.t_event')::uuid;
  v_o jsonb;
  v_placed uuid[];
  v_sizes int[];
  v_team uuid;
  v_before int;
begin
  begin perform public.shuffle_event_teams(v_e); raise exception 'FAIL teams: shuffled with no teams';
  exception when raise_exception then assert sqlerrm not like 'FAIL%', sqlerrm; end;
  begin perform public.set_event_team_count(v_e, 1); raise exception 'FAIL teams: 1 team';
  exception when invalid_parameter_value then null; end;
  begin perform public.set_event_team_count(v_e, 17); raise exception 'FAIL teams: 17 teams';
  exception when invalid_parameter_value then null; end;
  begin perform public.set_event_team_count(gen_random_uuid(), 4); raise exception 'FAIL teams: teams for no event';
  exception when no_data_found then null; end;

  perform public.set_event_team_count(v_e, 10);
  v_o := public.event_teams_overview(v_e);
  assert (select array_agg(t ->> 'name' order by (t ->> 'position')::int) from jsonb_array_elements(v_o -> 'teams') t)
         = array['Red', 'Blue', 'Green', 'Yellow', 'Purple', 'Orange', 'Pink', 'Teal', 'Team 9', 'Team 10'],
    'teams: default names are colors, then Team 9, Team 10';
  assert (select count(distinct t ->> 'color') from jsonb_array_elements(v_o -> 'teams') t) = 10
     and (v_o -> 'teams' -> 0 ->> 'color') = '#ef4444',
    'teams: each team has its own color';
  assert not (v_o -> 'settings' ->> 'include_officers')::boolean and not (v_o -> 'settings' ->> 'locked')::boolean,
    'teams: officers are excluded and teams unlocked by default';
  perform public.set_event_team_count(v_e, 16);
  assert jsonb_array_length(public.event_teams_overview(v_e) -> 'teams') = 16, 'teams: up to 16';
  perform public.set_event_team_count(v_e, 4);
  v_o := public.event_teams_overview(v_e);
  assert jsonb_array_length(v_o -> 'teams') = 4 and (v_o -> 'teams' -> 3 ->> 'name') = 'Yellow', 'teams: back to 4 (the last ones go)';

  -- Rename
  v_team := (v_o -> 'teams' -> 0 ->> 'id')::uuid;
  perform public.rename_event_team(v_team, '  Red   Dragons ');
  assert (public.event_teams_overview(v_e) -> 'teams' -> 0 ->> 'name') = 'Red Dragons', 'teams: rename (spaces tidied)';
  begin perform public.rename_event_team(v_team, '   '); raise exception 'FAIL teams: empty name';
  exception when invalid_parameter_value then null; end;
  begin perform public.rename_event_team(v_team, repeat('x', 31)); raise exception 'FAIL teams: 31-character name';
  exception when invalid_parameter_value then null; end;
  begin perform public.rename_event_team(gen_random_uuid(), 'Ghosts'); raise exception 'FAIL teams: renamed no team';
  exception when no_data_found then null; end;

  -- Links: https roblox.com only, like the game servers.
  perform public.set_event_team_link(v_team, 'https://www.roblox.com/share?code=red123&type=Server');
  perform public.set_event_team_link((v_o -> 'teams' -> 1 ->> 'id')::uuid, 'https://roblox.com/games/1/x?privateServerLinkCode=blue456');
  begin perform public.set_event_team_link(v_team, 'http://www.roblox.com/share?code=x'); raise exception 'FAIL teams: http link';
  exception when invalid_parameter_value then null; end;
  begin perform public.set_event_team_link(v_team, 'https://roblox.com.evil.example/share'); raise exception 'FAIL teams: look-alike host';
  exception when invalid_parameter_value then null; end;
  begin perform public.set_event_team_link(v_team, 'https://evilroblox.com/share'); raise exception 'FAIL teams: other host';
  exception when invalid_parameter_value then null; end;
  begin perform public.set_event_team_link(v_team, 'javascript:alert(1)'); raise exception 'FAIL teams: javascript link';
  exception when invalid_parameter_value then null; end;
  begin perform public.set_event_team_link(v_team, 'https://www.roblox.com/share?code="><script>'); raise exception 'FAIL teams: quotes in link';
  exception when invalid_parameter_value then null; end;
  assert (public.event_teams_overview(v_e) -> 'teams' -> 0 ->> 'url') = 'https://www.roblox.com/share?code=red123&type=Server',
    'teams: a bad link leaves the saved one';
  perform public.set_event_team_link((v_o -> 'teams' -> 3 ->> 'id')::uuid, 'https://www.roblox.com/share?code=yellow');
  perform public.set_event_team_link((v_o -> 'teams' -> 3 ->> 'id')::uuid, '  ');
  assert (public.event_teams_overview(v_e) -> 'teams' -> 3 ->> 'url') is null, 'teams: an empty link clears it';
  perform public.set_event_team_link((v_o -> 'teams' -> 2 ->> 'id')::uuid, 'https://www.roblox.com/share?code=green789');

  -- Random assignment: 10 members (the checked-in officer left out), balanced.
  v_placed := pg_temp.draw(v_e);
  assert cardinality(v_placed) = 10 and not ('00000000-0000-0000-0000-0000000007e2' = any (v_placed)), 'teams: every member placed, officers excluded';
  v_o := public.event_teams_overview(v_e);
  select array_agg(jsonb_array_length(t -> 'members')) into v_sizes from jsonb_array_elements(v_o -> 'teams') t;
  assert (select max(s) - min(s) from unnest(v_sizes) s) <= 1 and (select sum(s) from unnest(v_sizes) s) = 10,
    format('teams: balanced (%s)', v_sizes);
  assert jsonb_array_length(v_o -> 'unassigned') = 1 and (v_o -> 'unassigned' -> 0 ->> 'user_id') = '00000000-0000-0000-0000-0000000007e2',
    'teams: the officer is listed as not on a team';

  -- Including officers: 11 placed.
  perform public.update_event_team_settings(v_e, p_include_officers => true);
  assert cardinality(pg_temp.draw(v_e)) = 11, 'teams: officers included when asked';
  perform public.update_event_team_settings(v_e, p_include_officers => false);

  -- Balanced every time, with every team count.
  for i in 2..12 loop
    perform public.set_event_team_count(v_e, i);
    perform pg_temp.draw(v_e);
    select array_agg(jsonb_array_length(t -> 'members')) into v_sizes from jsonb_array_elements(public.event_teams_overview(v_e) -> 'teams') t;
    assert (select max(s) - min(s) from unnest(v_sizes) s) <= 1 and (select sum(s) from unnest(v_sizes) s) = 10,
      format('teams: balanced with %s teams (%s)', i, v_sizes);
  end loop;
  perform public.set_event_team_count(v_e, 4);
  perform pg_temp.draw(v_e);

  -- A reshuffle sends a few empty messages, not one per member.
  perform set_config('realtime.topic', 'team:' || v_e, true);
  v_before := (select count(*) from realtime.messages where topic = realtime.topic());
  perform public.shuffle_event_teams(v_e);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) - v_before between 1 and 3,
    'teams: a reshuffle broadcasts once per statement';

  -- That draw locked them: no reshuffle, no count change, no removing teams. Renames, links and moves still work.
  assert (public.event_teams_overview(v_e) -> 'settings' ->> 'locked')::boolean, 'teams: a draw locks them';
  begin perform public.shuffle_event_teams(v_e); raise exception 'FAIL teams: reshuffled locked teams';
  exception when raise_exception then assert sqlerrm not like 'FAIL%', sqlerrm; end;
  begin perform public.set_event_team_count(v_e, 5); raise exception 'FAIL teams: changed the count while locked';
  exception when raise_exception then assert sqlerrm not like 'FAIL%', sqlerrm; end;
  begin perform public.delete_event_teams(v_e); raise exception 'FAIL teams: removed locked teams';
  exception when raise_exception then assert sqlerrm not like 'FAIL%', sqlerrm; end;
  v_o := public.event_teams_overview(v_e);
  perform public.rename_event_team((v_o -> 'teams' -> 1 ->> 'id')::uuid, 'Blue Sharks');
  perform public.move_event_team_member(v_e, '00000000-0000-0000-0000-0000000007e3', (v_o -> 'teams' -> 0 ->> 'id')::uuid);
  assert exists (select 1 from jsonb_array_elements(public.event_teams_overview(v_e) -> 'teams' -> 0 -> 'members') m
                  where m ->> 'user_id' = '00000000-0000-0000-0000-0000000007e3'),
    'teams: moves work while locked';
  assert (public.event_teams_overview(v_e) -> 'teams' -> 1 ->> 'name') = 'Blue Sharks', 'teams: renames work while locked';
  perform public.update_event_team_settings(v_e, p_locked => false);
  perform set_config('test.t_red', v_o -> 'teams' -> 0 ->> 'id', true);
  perform set_config('test.t_blue', v_o -> 'teams' -> 1 ->> 'id', true);

  -- Moves: only to a team of the same event, only checked-in members; null takes them off.
  begin perform public.move_event_team_member(v_e, '00000000-0000-0000-0000-0000000007ed', v_team);
    raise exception 'FAIL teams: moved someone who is not checked in';
  exception when no_data_found then null; end;
  begin perform public.move_event_team_member(current_setting('test.t_other')::uuid, '00000000-0000-0000-0000-0000000007ee', v_team);
    raise exception 'FAIL teams: moved someone onto another event''s team';
  exception when no_data_found then null; end;
  begin perform public.owner_add_to_team(v_e, '00000000-0000-0000-0000-0000000007ed', v_team);
    raise exception 'FAIL teams: an officer (not the owner) added to a team';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from public.attendance where user_id = '00000000-0000-0000-0000-0000000007ed'),
    'teams: the refused add left no attendance';
end $$;

-- Newcomers (auto-assign off): a late arrival waits, then goes to the smallest team.
insert into public.attendance (event_id, user_id)
values (current_setting('test.t_event')::uuid, '00000000-0000-0000-0000-0000000007ef');
do $$ begin
  assert not exists (select 1 from public.event_team_members where user_id = '00000000-0000-0000-0000-0000000007ef'),
    'teams: with auto-assign off, a check-in isn''t put on a team';
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007e2","email":"teamofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_e uuid := current_setting('test.t_event')::uuid;
  v_min int;
  v_sizes int[];
begin
  select min(jsonb_array_length(t -> 'members')) into v_min from jsonb_array_elements(public.event_teams_overview(v_e) -> 'teams') t;
  assert public.assign_event_team_newcomers(v_e) = array['00000000-0000-0000-0000-0000000007ef']::uuid[],
    'teams: newcomers places only the newcomer (officers still excluded)';
  assert (select jsonb_array_length(t -> 'members') from jsonb_array_elements(public.event_teams_overview(v_e) -> 'teams') t
           where exists (select 1 from jsonb_array_elements(t -> 'members') m where m ->> 'user_id' = '00000000-0000-0000-0000-0000000007ef'))
         = v_min + 1,
    'teams: the newcomer went to a smallest team';
  assert public.assign_event_team_newcomers(v_e) = '{}', 'teams: nobody new, nobody placed';
  -- Newcomers works while locked.
  perform public.update_event_team_settings(v_e, p_locked => true);
  perform public.move_event_team_member(v_e, '00000000-0000-0000-0000-0000000007ef', null);
  assert public.assign_event_team_newcomers(v_e) = array['00000000-0000-0000-0000-0000000007ef']::uuid[],
    'teams: newcomers works while locked; removing takes them off';
  perform public.update_event_team_settings(v_e, p_locked => false);
end $$;
reset role;

-- The owner: add someone who isn't checked in, straight onto a team.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007e1","email":"teamowner@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_e uuid := current_setting('test.t_event')::uuid; v_blue uuid := current_setting('test.t_blue')::uuid;
begin
  begin perform public.owner_add_to_team(v_e, '00000000-0000-0000-0000-0000000007ed', current_setting('test.t_other')::uuid);
    raise exception 'FAIL teams: added to a team that isn''t this event''s';
  exception when no_data_found then null; end;
  begin perform public.owner_add_to_team(current_setting('test.t_future')::uuid, '00000000-0000-0000-0000-0000000007ed', v_blue);
    raise exception 'FAIL teams: added to another event with this event''s team';
  exception when no_data_found then null; end;
  assert public.owner_add_to_team(v_e, '00000000-0000-0000-0000-0000000007ed', v_blue) = 'added', 'teams: the owner adds and places';
  assert exists (select 1 from jsonb_array_elements(public.event_teams_overview(v_e) -> 'teams' -> 1 -> 'members') m
                  where m ->> 'user_id' = '00000000-0000-0000-0000-0000000007ed'),
    'teams: they are on the chosen team';
  -- Already attended: stays attended, moves to the chosen team.
  assert public.owner_add_to_team(v_e, '00000000-0000-0000-0000-0000000007e4', v_blue) = 'already_attended',
    'teams: someone already checked in is just placed';
end $$;
reset role;
do $$ begin
  assert (select is_manual and added_by = '00000000-0000-0000-0000-0000000007e1' from public.attendance
           where event_id = current_setting('test.t_event')::uuid and user_id = '00000000-0000-0000-0000-0000000007ed'),
    'teams: the owner''s add is a manual attendance entry, through owner_add_attendance';
  assert not (select is_manual from public.attendance
               where event_id = current_setting('test.t_event')::uuid and user_id = '00000000-0000-0000-0000-0000000007e4'),
    'teams: a real check-in stays real';
end $$;

-- Members see only their own team.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007ed","email":"teamlate@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_e uuid := current_setting('test.t_event')::uuid;
  v_row record;
begin
  select * into v_row from public.my_event_teams() where event_id = v_e;
  assert v_row.team_id = current_setting('test.t_blue')::uuid and v_row.team_name = 'Blue Sharks' and v_row.team_color = '#3b82f6',
    'teams: a member sees their own team''s name and color';
  assert v_row.url = 'https://roblox.com/games/1/x?privateServerLinkCode=blue456', 'teams: and its link while the event is live';
  assert not ('Lou L.' = any (v_row.teammates)), 'teams: teammates leave out the member themselves';
  assert 'Ben B.' = any (v_row.teammates), 'teams: teammates are first name and last initial';
  assert (select count(*) from public.my_event_teams()) = 1, 'teams: only events they are checked in to';
end $$;
reset role;
do $$
declare v_blue_names text[]; v_row record;
begin
  -- As the runner: Blue's real roster, to compare with what the member saw.
  select array_agg(private.raffle_short_name(p.full_name)) into v_blue_names
    from public.event_team_members m join public.profiles p on p.id = m.user_id
   where m.team_id = current_setting('test.t_blue')::uuid and m.user_id <> '00000000-0000-0000-0000-0000000007ed';
  perform set_config('test.t_blue_names', array_to_string(v_blue_names, '|'), true);
end $$;
-- Every member: exactly their team; never another team's link or names.
do $$
declare v_user text; v_row record; v_team uuid; v_roster text[]; v_all text;
begin
  foreach v_user in array array['e3', 'e4', 'e5', 'e6', 'e7', 'e8', 'e9', 'ea', 'eb', 'ec', 'ed', 'ef'] loop
    select m.team_id into v_team from public.event_team_members m
     where m.event_id = current_setting('test.t_event')::uuid and m.user_id = ('00000000-0000-0000-0000-0000000007' || v_user)::uuid;
    select coalesce(array_agg(private.raffle_short_name(p.full_name) order by private.raffle_short_name(p.full_name)), '{}') into v_roster
      from public.event_team_members m join public.profiles p on p.id = m.user_id
     where m.team_id = v_team and m.user_id <> ('00000000-0000-0000-0000-0000000007' || v_user)::uuid;
    perform set_config('request.jwt.claims', format('{"sub":"00000000-0000-0000-0000-0000000007%s","email":"x%s@umich.edu","role":"authenticated"}', v_user, v_user), true);
    set local role authenticated;
    select * into v_row from public.my_event_teams() where event_id = current_setting('test.t_event')::uuid;
    v_all := (select string_agg(t::text, ' ') from public.my_event_teams() t);
    reset role;
    assert v_row.team_id = v_team, format('teams: %s sees their own team', v_user);
    assert coalesce((select array_agg(x order by x) from unnest(v_row.teammates) x), '{}') = v_roster,
      format('teams: %s sees exactly their teammates', v_user);
    assert (select count(*) from public.event_teams t
             where t.event_id = current_setting('test.t_event')::uuid and t.id <> v_team and t.url is not null
               and position(t.url in v_all) > 0) = 0,
      format('teams: %s never sees another team''s link', v_user);
  end loop;
end $$;

-- Not checked in to this event: nothing about it, and no team changes.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007ee","email":"teamother@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert not exists (select 1 from public.my_event_teams() where event_id = current_setting('test.t_event')::uuid),
    'teams: another event''s member sees nothing of this one';
  perform set_config('realtime.topic', 'team:' || current_setting('test.t_event'), true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) = 0,
    'teams: only checked-in members receive this event''s team changes';
  perform set_config('realtime.topic', 'team:' || current_setting('test.t_other'), true);
end $$;
reset role;
-- A checked-in member and an officer receive them.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007e3","email":"teama@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  perform set_config('realtime.topic', 'team:' || current_setting('test.t_event'), true);
  assert (select count(*) from realtime.messages where topic = realtime.topic()) > 0, 'teams: checked-in members receive team changes';
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from realtime.messages where topic like 'team:%' and (payload - 'id') <> '{}'::jsonb),
    'teams: every live message is empty';
end $$;

-- Links only while the event is live; ended events drop out.
insert into public.event_teams (event_id, position, name, color, url)
values (current_setting('test.t_future')::uuid, 0, 'Red', '#ef4444', 'https://www.roblox.com/share?code=future'),
       (current_setting('test.t_future')::uuid, 1, 'Blue', '#3b82f6', null);
insert into public.event_team_members (event_id, user_id, team_id)
select current_setting('test.t_future')::uuid, '00000000-0000-0000-0000-0000000007e3', id
  from public.event_teams where event_id = current_setting('test.t_future')::uuid and position = 0;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007e3","email":"teama@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert (select team_name = 'Red' and url is null from public.my_event_teams() where event_id = current_setting('test.t_future')::uuid),
    'teams: before the event starts, the team shows but not its link';
end $$;
reset role;
update public.events set starts_at = now() - interval '3 hours', ends_at = now() - interval '1 hour'
 where id = current_setting('test.t_future')::uuid;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007e3","email":"teama@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert not exists (select 1 from public.my_event_teams() where event_id = current_setting('test.t_future')::uuid),
    'teams: an ended event drops out';
end $$;
reset role;
-- Not umich (a JWT without a umich.edu email): nothing.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007e3","email":"teama@gmail.com","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert not exists (select 1 from public.my_event_teams()), 'teams: nothing without a umich.edu session';
end $$;
reset role;

-- Auto-assign: check-ins go straight to the smallest team; officers only if included.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007e2","email":"teamofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
select pg_temp.draw(current_setting('test.t_event')::uuid); -- balanced to start
select public.update_event_team_settings(current_setting('test.t_event')::uuid, p_auto_assign => true);
select public.move_event_team_member(current_setting('test.t_event')::uuid, '00000000-0000-0000-0000-0000000007e2', null);
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007f1","email":"teamwalkin2@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_result jsonb;
begin
  v_result := public.check_in(current_setting('test.t_code'));
  assert v_result ->> 'status' = 'ok', 'teams: the walk-in checks in';
  assert (select team_id is not null from public.my_event_teams() where event_id = current_setting('test.t_event')::uuid),
    'teams: with auto-assign on, the check-in is put on a team';
end $$;
reset role;
do $$
declare v_sizes int[];
begin
  select array_agg((select count(*) from public.event_team_members m where m.team_id = t.id)::int) into v_sizes
    from public.event_teams t where t.event_id = current_setting('test.t_event')::uuid;
  assert (select max(s) - min(s) from unnest(v_sizes) s) <= 1, format('teams: auto-assign keeps them balanced (%s)', v_sizes);
  -- An officer's check-in (include_officers off) isn't placed.
  perform private.remove_attendance(current_setting('test.t_other')::uuid, '00000000-0000-0000-0000-0000000007e2', 'manual_entry_removed', null);
end $$;

-- The trigger can NEVER block or fail a check-in: force each part to fail and
-- the check-in still succeeds (the member is just left unassigned).
--  1. Placing them fails.
savepoint teams_trigger_fail;
create or replace function private.assign_to_smallest_team(p_event_id uuid, p_user_id uuid)
returns uuid language plpgsql set search_path = '' as $$
begin
  raise exception 'forced failure (test)';
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007ee","email":"teamother@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_result jsonb;
begin
  v_result := public.check_in(current_setting('test.t_code'));
  assert v_result ->> 'status' = 'ok', 'teams: a check-in succeeds when placing on a team fails';
  assert (select team_id is null from public.my_event_teams() where event_id = current_setting('test.t_event')::uuid),
    'teams: (and they are simply left unassigned)';
end $$;
reset role;
do $$ begin
  assert exists (select 1 from public.attendance where event_id = current_setting('test.t_event')::uuid
                  and user_id = '00000000-0000-0000-0000-0000000007ee'), 'teams: the check-in was recorded';
end $$;
rollback to savepoint teams_trigger_fail;
--  2. Reading the settings fails (the table is gone).
savepoint teams_trigger_fail;
alter table public.event_team_settings rename to event_team_settings_gone;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007ee","email":"teamother@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert public.check_in(current_setting('test.t_code')) ->> 'status' = 'ok',
    'teams: a check-in succeeds when reading the team settings fails';
end $$;
reset role;
rollback to savepoint teams_trigger_fail;
--  3. Taking the lock fails.
savepoint teams_trigger_fail;
create or replace function private.lock_event_teams(p_event_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  raise exception 'lock timeout (test)' using errcode = '55P03';
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007ee","email":"teamother@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert public.check_in(current_setting('test.t_code')) ->> 'status' = 'ok',
    'teams: a check-in succeeds when the team lock can''t be taken';
end $$;
reset role;
rollback to savepoint teams_trigger_fail;
do $$ begin
  assert pg_get_functiondef('private.auto_assign_team()'::regprocedure) ~ 'lock_timeout'
     and pg_get_functiondef('private.auto_assign_team()'::regprocedure) ~ 'pg_try_advisory_xact_lock'
     and pg_get_functiondef('private.auto_assign_team()'::regprocedure) !~ 'perform private.lock_event_teams',
    'teams: the check-in trigger never waits for the team lock';
  assert pg_get_functiondef('public.place_me_on_team(uuid)'::regprocedure) ~ 'lock_event_teams.*auto_place'
     and pg_get_functiondef('private.auto_place(uuid, uuid)'::regprocedure) ~ 'auto_assign',
    'teams: placed after the lock, with the settings read then';
  assert not has_function_privilege('anon', 'public.place_me_on_team(uuid)', 'execute')
     and not has_function_privilege('authenticated', 'private.auto_place(uuid, uuid)', 'execute'), 'teams: placing grants';
  assert pg_get_functiondef('private.lock_event_teams(uuid)'::regprocedure) ~ 'pg_advisory_xact_lock',
    'teams: one lock per event serializes team changes';
end $$;

-- Removing a check-in takes them off their team; deleting the event deletes its teams.
select private.remove_attendance(current_setting('test.t_event')::uuid, '00000000-0000-0000-0000-0000000007e5', 'manual_entry_removed', null);
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007e2","email":"teamofficer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_e uuid := current_setting('test.t_event')::uuid;
begin
  assert not exists (select 1 from jsonb_array_elements(public.event_teams_overview(v_e) -> 'teams') t,
                                   jsonb_array_elements(t -> 'members') m
                      where m ->> 'user_id' = '00000000-0000-0000-0000-0000000007e5'),
    'teams: removing a check-in takes them off their team';
  -- Fewer teams: the removed team's members become unassigned.
  perform public.set_event_team_count(v_e, 3);
  assert jsonb_array_length(public.event_teams_overview(v_e) -> 'unassigned') >= 2, 'teams: fewer teams leaves their members unassigned';
  perform public.delete_event_teams(v_e);
  assert jsonb_array_length(public.event_teams_overview(v_e) -> 'teams') = 0, 'teams: remove teams';
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from public.event_team_members where event_id = current_setting('test.t_event')::uuid)
     and not exists (select 1 from public.event_team_settings where event_id = current_setting('test.t_event')::uuid),
    'teams: removing teams removes everyone''s place and the settings';
  alter table public.attendance disable trigger attendance_protect; -- it has attendance
  delete from public.events where id = current_setting('test.t_future')::uuid;
  alter table public.attendance enable trigger attendance_protect;
  assert not exists (select 1 from public.event_teams where event_id = current_setting('test.t_future')::uuid),
    'teams: deleting an event deletes its teams';
end $$;

-------------------------------------------------------------------------------
-- Team capacity: an optional limit per team (officers set it, 1–200);
-- Randomly assign / Reshuffle stays as even as the limits allow and never goes
-- over one, extra people stay unassigned (dont_fit); officers are placed
-- first, one per team before any team gets two, and count toward the limit;
-- newcomers and auto-assign go to the smallest team with room; moving into a
-- full team needs the override; a full or failing team never blocks a check-in.
-------------------------------------------------------------------------------

-- Setup: 801–804 officers and 811–81c twelve members, all checked in to
-- "Capacity night"; 821 a walk-in who checks in with the code.
insert into auth.users (id, email, raw_user_meta_data)
select ('00000000-0000-0000-0000-000000000' || x)::uuid, 'cap' || x || '@umich.edu',
       jsonb_build_object('full_name', 'Cap ' || upper(x) || ' Person')
  from unnest(array['801', '802', '803', '804', '811', '812', '813', '814', '815', '816',
                    '817', '818', '819', '81a', '81b', '81c', '821', '822']) as x;
insert into auth.identities (user_id, provider, provider_id, identity_data)
select u.id, 'google', u.id::text, u.raw_user_meta_data || jsonb_build_object('email', u.email)
  from auth.users u where not exists (select 1 from auth.identities i where i.user_id = u.id);
update public.profiles set is_officer = true
 where id in ('00000000-0000-0000-0000-000000000801', '00000000-0000-0000-0000-000000000802',
              '00000000-0000-0000-0000-000000000803', '00000000-0000-0000-0000-000000000804');
do $$
declare v_e uuid;
begin
  insert into public.events (title, starts_at, ends_at, checkin_open)
  values ('Capacity night', now() - interval '1 hour', now() + interval '1 hour', true) returning id into v_e;
  insert into public.attendance (event_id, user_id)
  select v_e, ('00000000-0000-0000-0000-000000000' || x)::uuid
    from unnest(array['801', '802', '803', '804', '811', '812', '813', '814', '815', '816',
                      '817', '818', '819', '81a', '81b', '81c']) as x;
  perform set_config('test.c_event', v_e::text, true);
  perform set_config('test.c_code', (select code from public.event_codes where event_id = v_e), true);
end $$;

-- Test helpers (dropped at the end): team sizes and officer counts, in team order.
create function pg_temp.cap_sizes(p_event uuid) returns int[] language sql security definer set search_path = '' as $$
  select array_agg((select count(*) from public.event_team_members m where m.team_id = t.id)::int order by t.position)
    from public.event_teams t where t.event_id = p_event $$;
create function pg_temp.cap_officers(p_event uuid) returns int[] language sql security definer set search_path = '' as $$
  select array_agg((select count(*) from public.event_team_members m join public.profiles p on p.id = m.user_id
                     where m.team_id = t.id and p.is_officer)::int order by t.position)
    from public.event_teams t where t.event_id = p_event $$;
create function pg_temp.cap_team(p_event uuid, p_position int) returns uuid language sql security definer set search_path = '' as $$
  select id from public.event_teams where event_id = p_event and position = p_position $$;
grant execute on function pg_temp.cap_sizes(uuid), pg_temp.cap_officers(uuid), pg_temp.cap_team(uuid, int) to authenticated;

-- The share-out (pure): as even as possible, never over a limit, low limits filled first.
do $$ begin
  assert private.team_targets('{null,null,null}', 10) = '{4,3,3}', 'capacity: no limits, sizes differ by at most 1';
  assert private.team_targets('{5,null,null}', 30) = '{5,13,12}', 'capacity: a low limit is filled, the rest spread evenly';
  assert private.team_targets('{3,8,8}', 15) = '{3,6,6}', 'capacity: limits that bind and limits that don''t';
  assert private.team_targets('{20,20,20}', 70) = '{20,20,20}', 'capacity: more people than room fills every team to its limit';
  assert private.team_targets('{2,3,null,null}', 3) = '{1,1,1,0}', 'capacity: fewer people than teams';
  assert private.team_targets('{1,1}', 0) = '{0,0}', 'capacity: nobody';
end $$;

-- Access: officers only; 1–200; no grants on the helpers; members can't call it.
do $$ begin
  assert has_function_privilege('authenticated', 'public.set_event_team_max(uuid, integer)', 'execute')
     and not has_function_privilege('anon', 'public.set_event_team_max(uuid, integer)', 'execute')
     and not has_function_privilege('anon', 'public.move_event_team_member(uuid, uuid, uuid, boolean)', 'execute')
     and not has_function_privilege('anon', 'public.owner_add_to_team(uuid, uuid, uuid, boolean)', 'execute')
     and not has_function_privilege('authenticated', 'private.team_targets(integer[], integer)', 'execute')
     and not has_function_privilege('authenticated', 'private.check_team_room(uuid, uuid)', 'execute'),
    'capacity: grants';
  assert to_regprocedure('public.move_event_team_member(uuid, uuid, uuid)') is null
     and to_regprocedure('public.owner_add_to_team(uuid, uuid, uuid)') is null,
    'capacity: the old three-argument functions are gone (no ambiguous overloads)';
  assert pg_get_functiondef('public.shuffle_event_teams(uuid)'::regprocedure) ~ 'private\.secure_shuffle'
     and pg_get_functiondef('public.shuffle_event_teams(uuid)'::regprocedure) !~* '[^_]random\(|gen_random_uuid',
    'capacity: the reshuffle still only uses secure randomness';
end $$;

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000801","email":"cap801@umich.edu","role":"authenticated"}', true);
set local role authenticated;
select public.set_event_team_count(current_setting('test.c_event')::uuid, 3);
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000811","email":"cap811@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  begin perform public.set_event_team_max(pg_temp.cap_team(current_setting('test.c_event')::uuid, 0), 5);
    raise exception 'FAIL capacity: a member set a limit';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- As an officer from here on.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000801","email":"cap801@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_e uuid := current_setting('test.c_event')::uuid; v_o jsonb;
begin
  begin perform public.set_event_team_max(pg_temp.cap_team(v_e, 0), 0); raise exception 'FAIL capacity: limit 0';
  exception when invalid_parameter_value then null; end;
  begin perform public.set_event_team_max(pg_temp.cap_team(v_e, 0), 201); raise exception 'FAIL capacity: limit 201';
  exception when invalid_parameter_value then null; end;
  begin perform public.set_event_team_max(gen_random_uuid(), 5); raise exception 'FAIL capacity: unknown team';
  exception when no_data_found then null; end;

  -- Limits: 2, none, none. Twelve members (officers not included) → 2, 5, 5.
  perform public.set_event_team_max(pg_temp.cap_team(v_e, 0), 2);
  assert cardinality(pg_temp.draw(v_e)) = 12, 'capacity: everyone placed when there is room';
  assert pg_temp.cap_sizes(v_e) = '{2,5,5}', format('capacity: low limit filled, the rest even (%s)', pg_temp.cap_sizes(v_e));
  assert pg_temp.cap_officers(v_e) = '{0,0,0}', 'capacity: officers left out unless included';
  v_o := public.event_teams_overview(v_e);
  assert (v_o -> 'teams' -> 0 ->> 'max_size')::int = 2 and v_o -> 'teams' -> 1 -> 'max_size' = 'null'::jsonb,
    'capacity: the overview shows each team''s limit';
  assert (v_o ->> 'dont_fit')::int = 0, 'capacity: nobody is short of room while a team has no limit';

  -- Overflow: limits 3, 3, 3 → 9 placed, 3 unassigned, "3 people don't fit".
  perform public.set_event_team_max(pg_temp.cap_team(v_e, 1), 3);
  perform public.set_event_team_max(pg_temp.cap_team(v_e, 2), 3);
  perform public.set_event_team_max(pg_temp.cap_team(v_e, 0), 3);
  assert cardinality(pg_temp.draw(v_e)) = 9, 'capacity: only as many as fit are placed';
  assert pg_temp.cap_sizes(v_e) = '{3,3,3}', 'capacity: no team goes over its limit';
  v_o := public.event_teams_overview(v_e);
  assert jsonb_array_length(v_o -> 'unassigned') = 3 + 4, 'capacity: the extra 3 (and the 4 officers) are unassigned';
  assert (v_o ->> 'dont_fit')::int = 3, format('capacity: 3 people don''t fit (%s)', v_o ->> 'dont_fit');

  -- Lowering a limit below a team's size takes nobody off (shown as over).
  perform public.set_event_team_max(pg_temp.cap_team(v_e, 0), 1);
  assert pg_temp.cap_sizes(v_e) = '{3,3,3}', 'capacity: lowering a limit takes nobody off';
  perform public.set_event_team_max(pg_temp.cap_team(v_e, 0), null);
  perform public.set_event_team_max(pg_temp.cap_team(v_e, 1), null);
  perform public.set_event_team_max(pg_temp.cap_team(v_e, 2), null);
  assert (public.event_teams_overview(v_e) ->> 'dont_fit')::int = 0, 'capacity: clearing the limits';
end $$;

-- Officer spreading: officers first, one per team before any team gets two.
do $$
declare v_e uuid := current_setting('test.c_event')::uuid; v_off int[];
begin
  perform public.update_event_team_settings(v_e, p_include_officers => true);
  -- 4 teams, 4 officers → 1, 1, 1, 1 (every time).
  perform public.set_event_team_count(v_e, 4);
  for i in 1..15 loop
    perform pg_temp.draw(v_e);
    assert pg_temp.cap_officers(v_e) = '{1,1,1,1}', format('capacity: 4 teams / 4 officers → one each (%s)', pg_temp.cap_officers(v_e));
    assert pg_temp.cap_sizes(v_e) = '{4,4,4,4}', format('capacity: 16 people in 4 teams (%s)', pg_temp.cap_sizes(v_e));
  end loop;
  -- 3 teams, 4 officers → 2, 1, 1 (in some order), sizes still even.
  perform public.set_event_team_count(v_e, 3);
  for i in 1..15 loop
    perform pg_temp.draw(v_e);
    select array_agg(x order by x desc) into v_off from unnest(pg_temp.cap_officers(v_e)) x;
    assert v_off = '{2,1,1}', format('capacity: 3 teams / 4 officers → 2, 1, 1 (%s)', v_off);
    select array_agg(x order by x) into v_off from unnest(pg_temp.cap_sizes(v_e)) x;
    assert v_off = '{5,5,6}', format('capacity: 16 people in 3 teams (%s)', v_off);
  end loop;
  -- Officers count toward the limit, and are placed before members: limits 2, 2, 2
  -- hold 6: all 4 officers and 2 members; 10 don't fit.
  perform public.set_event_team_max(pg_temp.cap_team(v_e, 0), 2);
  perform public.set_event_team_max(pg_temp.cap_team(v_e, 1), 2);
  perform public.set_event_team_max(pg_temp.cap_team(v_e, 2), 2);
  assert cardinality(pg_temp.draw(v_e)) = 6, 'capacity: 6 places';
  assert (select sum(x) from unnest(pg_temp.cap_officers(v_e)) x) = 4, 'capacity: officers count toward the limit and go first';
  assert pg_temp.cap_sizes(v_e) = '{2,2,2}', 'capacity: officers never push a team over';
  assert (public.event_teams_overview(v_e) ->> 'dont_fit')::int = 10, 'capacity: 10 don''t fit';
  perform public.update_event_team_settings(v_e, p_include_officers => false);
end $$;

-- Newcomers: the smallest team that still has room; none placed when all are full.
do $$
declare v_e uuid := current_setting('test.c_event')::uuid; v_placed uuid[];
begin
  -- Limits 2, 4, none. Team 1: 811 812 (full), team 2: 813–815, team 3: 816–819.
  perform public.set_event_team_max(pg_temp.cap_team(v_e, 1), 4);
  perform public.set_event_team_max(pg_temp.cap_team(v_e, 2), null);
  perform public.move_event_team_member(v_e, a.user_id, null) from public.attendance a where a.event_id = v_e;
  perform public.move_event_team_member(v_e, ('00000000-0000-0000-0000-000000000' || x)::uuid, pg_temp.cap_team(v_e, 0))
    from unnest(array['811', '812']) x;
  perform public.move_event_team_member(v_e, ('00000000-0000-0000-0000-000000000' || x)::uuid, pg_temp.cap_team(v_e, 1))
    from unnest(array['813', '814', '815']) x;
  perform public.move_event_team_member(v_e, ('00000000-0000-0000-0000-000000000' || x)::uuid, pg_temp.cap_team(v_e, 2))
    from unnest(array['816', '817', '818', '819']) x;
  assert pg_temp.cap_sizes(v_e) = '{2,3,4}', 'capacity: newcomer setup';
  -- 81a goes to team 2 (team 1 is smaller but full), filling it; 81b and 81c to team 3.
  v_placed := public.assign_event_team_newcomers(v_e);
  assert cardinality(v_placed) = 3, 'capacity: every newcomer placed (team 3 has no limit)';
  assert pg_temp.cap_sizes(v_e) = '{2,4,6}', format('capacity: newcomers skip full teams (%s)', pg_temp.cap_sizes(v_e));
  assert exists (select 1 from jsonb_array_elements(public.event_teams_overview(v_e) -> 'teams' -> 1 -> 'members') m
                  where m ->> 'user_id' = '00000000-0000-0000-0000-00000000081a'),
    'capacity: the smallest team WITH ROOM, not the smallest team';
  -- Every team limited and full: a newcomer stays unassigned, "1 person doesn't fit".
  perform public.set_event_team_max(pg_temp.cap_team(v_e, 2), 5);
  perform public.move_event_team_member(v_e, '00000000-0000-0000-0000-00000000081c', null);
  assert cardinality(public.assign_event_team_newcomers(v_e)) = 0, 'capacity: nobody placed when every team is full';
  assert (public.event_teams_overview(v_e) ->> 'dont_fit')::int = 1, 'capacity: the one left over doesn''t fit';
  -- A place opens: they're placed.
  perform public.set_event_team_max(pg_temp.cap_team(v_e, 2), 6);
  assert cardinality(public.assign_event_team_newcomers(v_e)) = 1, 'capacity: placed once there is room';
  assert pg_temp.cap_sizes(v_e) = '{2,4,6}' and (public.event_teams_overview(v_e) ->> 'dont_fit')::int = 0,
    'capacity: everyone fits again';
end $$;

-- Moving into a full team: refused with "<Team> is full (n/max)" unless overridden.
do $$
declare v_e uuid := current_setting('test.c_event')::uuid; v_msg text; v_hint text; v_name text;
begin
  v_name := public.event_teams_overview(v_e) -> 'teams' -> 0 ->> 'name';
  begin
    perform public.move_event_team_member(v_e, '00000000-0000-0000-0000-000000000813', pg_temp.cap_team(v_e, 0));
    raise exception 'FAIL capacity: moved into a full team';
  exception when raise_exception then
    get stacked diagnostics v_msg = message_text, v_hint = pg_exception_hint;
  end;
  assert v_msg = v_name || ' is full (2/2)' and v_hint = 'team_full', format('capacity: the full message (%s / %s)', v_msg, v_hint);
  assert pg_temp.cap_sizes(v_e) = '{2,4,6}', 'capacity: a refused move changes nothing';
  -- Someone already on the full team: no change, no error.
  perform public.move_event_team_member(v_e, '00000000-0000-0000-0000-000000000811', pg_temp.cap_team(v_e, 0));
  -- Override: Move anyway.
  perform public.move_event_team_member(v_e, '00000000-0000-0000-0000-000000000813', pg_temp.cap_team(v_e, 0), true);
  assert pg_temp.cap_sizes(v_e) = '{3,3,6}', 'capacity: the override goes over the limit';
  assert (public.event_teams_overview(v_e) ->> 'dont_fit')::int = 0, 'capacity: nobody waiting, so nobody short';
end $$;
reset role;

-- The owner's Add to team: the same full check, before anything is recorded.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000007e1","email":"teamowner@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_e uuid := current_setting('test.c_event')::uuid;
begin
  begin
    perform public.owner_add_to_team(v_e, '00000000-0000-0000-0000-000000000822', pg_temp.cap_team(v_e, 2));
    raise exception 'FAIL capacity: owner added to a full team';
  exception when raise_exception then null; end;
  assert not exists (select 1 from public.attendance where event_id = v_e and user_id = '00000000-0000-0000-0000-000000000822'),
    'capacity: a refused add records no attendance';
  assert public.owner_add_to_team(v_e, '00000000-0000-0000-0000-000000000822', pg_temp.cap_team(v_e, 2), true) = 'added',
    'capacity: the owner can add anyway';
  assert pg_temp.cap_sizes(v_e) = '{3,3,7}', 'capacity: and they are on that team';
end $$;
reset role;

-- Check-in safety: with auto-assign on and every team full, a check-in
-- succeeds and the member is left unassigned ("doesn't fit").
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000801","email":"cap801@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_e uuid := current_setting('test.c_event')::uuid;
begin
  perform public.set_event_team_max(pg_temp.cap_team(v_e, 1), 3);
  perform public.update_event_team_settings(v_e, p_auto_assign => true);
end $$;
reset role;
savepoint capacity_full;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000821","email":"cap821@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert public.check_in(current_setting('test.c_code')) ->> 'status' = 'ok', 'capacity: a check-in succeeds when every team is full';
  assert (select team_id is null from public.my_event_teams() where event_id = current_setting('test.c_event')::uuid),
    'capacity: (and the member is left unassigned)';
end $$;
reset role;
do $$ begin
  assert exists (select 1 from public.attendance where event_id = current_setting('test.c_event')::uuid
                  and user_id = '00000000-0000-0000-0000-000000000821'), 'capacity: the check-in was recorded';
end $$;
rollback to savepoint capacity_full;
-- With room, auto-assign uses it.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000801","email":"cap801@umich.edu","role":"authenticated"}', true);
set local role authenticated;
select public.set_event_team_max(pg_temp.cap_team(current_setting('test.c_event')::uuid, 1), 4);
reset role;
savepoint capacity_room;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000821","email":"cap821@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert public.check_in(current_setting('test.c_code')) ->> 'status' = 'ok', 'capacity: check-in with room';
  assert (select team_id = pg_temp.cap_team(current_setting('test.c_event')::uuid, 1)
            from public.my_event_teams() where event_id = current_setting('test.c_event')::uuid),
    'capacity: auto-assign takes the one team with room';
end $$;
reset role;
rollback to savepoint capacity_room;
-- Forced failure inside the new placement code: the check-in still succeeds.
savepoint capacity_fail;
create or replace function private.assign_to_smallest_team(p_event_id uuid, p_user_id uuid)
returns uuid language plpgsql set search_path = '' as $$
begin
  raise exception 'forced failure (capacity test)';
end $$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000821","email":"cap821@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert public.check_in(current_setting('test.c_code')) ->> 'status' = 'ok',
    'capacity: a check-in succeeds when placing on a team fails';
  assert (select team_id is null from public.my_event_teams() where event_id = current_setting('test.c_event')::uuid),
    'capacity: (and the member is left unassigned)';
end $$;
reset role;
rollback to savepoint capacity_fail;
do $$ begin
  assert pg_get_functiondef('private.auto_assign_team()'::regprocedure)
           ~ 'begin.*auto_place.*exception when others',
    'capacity: auto-assign still places people inside the error-swallowing block';
  assert not exists (select 1 from realtime.messages where topic like 'team:%' and (payload - 'id') <> '{}'::jsonb),
    'capacity: every live message was empty';
end $$;
drop function pg_temp.cap_sizes(uuid);
drop function pg_temp.cap_officers(uuid);
drop function pg_temp.cap_team(uuid, int);

-------------------------------------------------------------------------------
-- The owner deletes an account: sign-in off and optional data gone; name,
-- uniqname, email, attendance and raffle wins stay, unchanged and counted;
-- nobody else is touched; they're never drawn or put on a team again. Only the
-- owner can do it, and never to an owner.
--   901 the member who leaves, 902 a bystander, 903 an officer who leaves
-------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000000901', 'leaver901@umich.edu'),
  ('00000000-0000-0000-0000-000000000902', 'stays902@umich.edu'),
  ('00000000-0000-0000-0000-000000000903', 'exofficer903@umich.edu');
insert into auth.identities (user_id, provider, provider_id, identity_data)
select u.id, 'google', u.id::text, jsonb_build_object('email', u.email, 'full_name', 'Test ' || split_part(u.email, '@', 1), 'picture', 'https://pic/x', 'avatar_url', 'https://pic/x')
  from auth.users u where u.email in ('leaver901@umich.edu', 'stays902@umich.edu', 'exofficer903@umich.edu');
update public.profiles set is_officer = true where id = '00000000-0000-0000-0000-000000000903';
update public.profiles set nickname = 'Nick', roblox_username = 'Rbx_901', roblox_user_id = 901901, onboarded_at = now()
 where id in ('00000000-0000-0000-0000-000000000901', '00000000-0000-0000-0000-000000000902', '00000000-0000-0000-0000-000000000903');

-- Rows anywhere (public, private, auth) that still mention this text.
create function pg_temp.mentions(p_text text) returns text[] language plpgsql as $$
declare r record; n int; v_out text[] := '{}';
begin
  for r in select format('%I.%I', table_schema, table_name) as t from information_schema.tables
            where table_schema in ('public', 'private', 'auth') and table_type = 'BASE TABLE' loop
    execute format('select count(*) from %s x where x::text ilike %L', r.t, '%' || p_text || '%') into n;
    if n > 0 then v_out := v_out || (r.t || ':' || n); end if;
  end loop;
  return v_out;
end $$;

do $$
declare
  v_event uuid; v_wheel uuid; v_question uuid; v_poll uuid; v_option uuid; v_team uuid; u uuid;
  c_officer constant uuid := '00000000-0000-0000-0000-000000000903';
begin
  perform set_config('request.jwt.claims', '', true);
  insert into public.events (title, starts_at, ends_at, created_by)
  values ('Leaving party', now() - interval '1 hour', now() + interval '1 hour', c_officer) returning id into v_event;
  insert into public.raffle_wheels (event_id, name, created_by) values (v_event, 'Prize', c_officer) returning id into v_wheel;
  insert into public.event_questions (event_id, text, created_by) values (v_event, 'Best game?', c_officer) returning id into v_question;
  insert into public.event_polls (event_id, question, kind, created_by) values (v_event, 'Which?', 'single', c_officer) returning id into v_poll;
  insert into public.event_poll_options (poll_id, position, text) values (v_poll, 1, 'A') returning id into v_option;
  insert into public.event_teams (event_id, position, name, color) values (v_event, 0, 'Red', '#ff0000') returning id into v_team;
  foreach u in array array['00000000-0000-0000-0000-000000000901', '00000000-0000-0000-0000-000000000902']::uuid[] loop
    insert into public.event_rsvps (event_id, user_id) values (v_event, u);
    insert into public.attendance (event_id, user_id, is_manual, added_by) values (v_event, u, true, c_officer);
    insert into public.event_team_members (event_id, user_id, team_id) values (v_event, u, v_team);
    insert into public.raffle_draws (wheel_id, winner_user_id, drawn_by) values (v_wheel, u, c_officer);
    insert into public.question_answers (question_id, sender_id, text) values (v_question, u, 'answer');
    insert into public.poll_voters (poll_id, user_id) values (v_poll, u);
    insert into private.poll_counts as c (poll_id, option_id, votes) values (v_poll, v_option, 1) on conflict (option_id) do update set votes = c.votes + 1;
    insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
    select u, 'https://fcm.googleapis.com/fcm/send/' || u, repeat('A', 87), repeat('A', 22);
    insert into private.checkin_failures (user_id) values (u);
    insert into private.roblox_lookups (user_id) values (u);
    insert into private.rsvp_changes (user_id) values (u);
    insert into auth.sessions (user_id) values (u), (u);
  end loop;
  perform set_config('test.d_event', v_event::text, true);
  perform set_config('test.d_poll', v_poll::text, true);
  perform set_config('test.d_attendance', (select jsonb_agg(to_jsonb(a) order by a.user_id)::text from public.attendance a where a.event_id = v_event), true);
  -- More RSVP changes than the limit: deleting must not trip over it.
  -- (the member's, and the owner's, who does the deleting).
  insert into private.rsvp_changes (user_id)
  select x.id from generate_series(1, 20), unnest(array['00000000-0000-0000-0000-000000000901', '00000000-0000-0000-0000-00000000000a']::uuid[]) as x(id);
  -- A second wheel, where both were skipped ("not here").
  insert into public.raffle_wheels (event_id, name, created_by) values (v_event, 'Second prize', c_officer) returning id into v_wheel;
  insert into public.raffle_draws (wheel_id, winner_user_id, drawn_by, status)
  select v_wheel, x.id, c_officer, 'skipped' from unnest(array['00000000-0000-0000-0000-000000000901', '00000000-0000-0000-0000-000000000902']::uuid[]) as x(id);
  perform set_config('test.d_owner_changes', (select count(*) from private.rsvp_changes where user_id = '00000000-0000-0000-0000-00000000000a')::text, true);
  perform set_config('test.d_wins', (select jsonb_agg(to_jsonb(d) order by d.id)::text from public.raffle_draws d where d.status = 'won'), true);
  perform set_config('test.d_before', array_to_string(pg_temp.mentions('0000000902'), ' '), true);
end $$;

-- Refused: signed out, nobody, a member (for themselves or someone else), an
-- officer; the owner on themselves or another owner; someone unknown.
do $$ begin
  assert not has_function_privilege('anon', 'public.owner_delete_account(uuid)', 'execute'), 'delete account: not for signed-out callers';
  assert to_regprocedure('public.delete_my_account()') is null, 'delete account: there is no self-serve version';
  assert not has_table_privilege('authenticated', 'private.rsvp_changes', 'select'), 'rsvp limit: members cannot read the log';
end $$;
create function pg_temp.refused_delete(p_user uuid) returns text language plpgsql as $$
begin
  perform public.owner_delete_account(p_user);
  return 'accepted';
exception when others then return sqlstate;
end $$;
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert pg_temp.refused_delete('00000000-0000-0000-0000-000000000901') = '42501', 'delete account: refused with nobody signed in';
end $$;
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000901","email":"leaver901@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert pg_temp.refused_delete('00000000-0000-0000-0000-000000000901') = '42501', 'delete account: a member can''t delete themselves';
  assert pg_temp.refused_delete('00000000-0000-0000-0000-000000000902') = '42501', 'delete account: a member can''t delete someone else';
end $$;
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000903","email":"exofficer903@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert pg_temp.refused_delete('00000000-0000-0000-0000-000000000901') = '42501', 'delete account: an officer can''t delete a member';
  assert pg_temp.refused_delete('00000000-0000-0000-0000-000000000903') = '42501', 'delete account: an officer can''t delete themselves';
  assert pg_temp.refused_delete('00000000-0000-0000-0000-00000000000a') = '42501', 'delete account: an officer can''t delete the owner';
end $$;
reset role;
update public.profiles set is_owner = true where id = '00000000-0000-0000-0000-000000000903'; -- a second owner, for now
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert pg_temp.refused_delete('00000000-0000-0000-0000-00000000000a') = 'P0001', 'delete account: the owner can''t delete themselves';
  assert pg_temp.refused_delete('00000000-0000-0000-0000-000000000903') = 'P0001', 'delete account: nor another owner';
  assert pg_temp.refused_delete('00000000-0000-0000-0000-0000000009ff') = 'P0002', 'delete account: unknown member';
  assert pg_temp.refused_delete(null) = 'P0002', 'delete account: no member given';
end $$;
reset role;
update public.profiles set is_owner = false where id = '00000000-0000-0000-0000-000000000903';
drop function pg_temp.refused_delete(uuid);
do $$ begin
  assert (select deactivated_at is null and is_owner from public.profiles where id = '00000000-0000-0000-0000-00000000000a')
     and not exists (select 1 from public.profiles where deactivated_at is not null)
     and not exists (select 1 from auth.users where banned_until is not null), 'delete account: refusals change nothing';
end $$;

-- What officers see before.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
select set_config('test.d_analytics', (public.officer_analytics(null, null) #- '{events}')::text, true);
reset role;

-- The owner deletes the member's account; then the member's old token.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
select public.owner_delete_account('00000000-0000-0000-0000-000000000901');
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000901","email":"leaver901@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_event uuid := current_setting('test.d_event')::uuid;
begin
  -- The old access token still verifies for a while, but can't do anything.
  assert not private.is_umich() and not private.is_officer(), 'delete account: the old token counts for nothing';
  assert public.check_in('ABCDE') ->> 'status' = 'not_umich', 'delete account: the old token cannot check in';
  assert (select count(*) from public.my_open_questions()) = 0, 'delete account: the old token gets no live questions';
  begin
    insert into public.event_rsvps (event_id) values (v_event);
    raise exception 'FAIL: RSVP after deleting the account';
  exception when insufficient_privilege then null; end;
  update public.profiles set nickname = 'Back' where id = '00000000-0000-0000-0000-000000000901';
  assert not found, 'delete account: the old token cannot edit the profile';
  begin
    update public.profiles set deactivated_at = null where id = '00000000-0000-0000-0000-000000000901';
    raise exception 'FAIL: a member reactivated themselves';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

do $$
declare
  v_event uuid := current_setting('test.d_event')::uuid;
  c_uid constant uuid := '00000000-0000-0000-0000-000000000901';
  p public.profiles; u auth.users;
begin
  -- Kept.
  select * into p from public.profiles where id = c_uid;
  assert p.full_name = 'Test leaver901' and p.uniqname = 'leaver901' and p.onboarded_at is not null, 'delete account: name and uniqname stay';
  assert p.deactivated_at is not null, 'delete account: the profile is marked';
  assert (select jsonb_agg(to_jsonb(a) order by a.user_id)::text from public.attendance a where a.event_id = v_event)
         = current_setting('test.d_attendance'), 'delete account: attendance is unchanged, manual entry and who added it included';
  -- Removed.
  assert p.nickname is null and p.roblox_username is null and p.roblox_user_id is null and not p.is_officer, 'delete account: optional details are gone';
  assert (select array_agg(split_part(m, ':', 1) order by m) from unnest(pg_temp.mentions('0000000901')) m)
         = array['auth.identities', 'auth.users', 'private.audit_log', 'public.attendance', 'public.profiles', 'public.raffle_draws'],
    'delete account: they are in no other table (the log says who deleted them), got ' || pg_temp.mentions('0000000901')::text;
  assert (select count(*) from public.question_answers a join public.event_questions q on q.id = a.question_id where q.event_id = v_event) = 1,
    'delete account: their answer is deleted, not just unsigned';
  assert (select jsonb_agg(to_jsonb(d) order by d.id)::text from public.raffle_draws d where d.status = 'won') = current_setting('test.d_wins'),
    'delete account: every raffle win stays, unchanged';
  assert array(select d.winner_user_id from public.raffle_draws d join public.raffle_wheels w on w.id = d.wheel_id where w.event_id = v_event and d.status = 'skipped')
         = array['00000000-0000-0000-0000-000000000902']::uuid[], 'delete account: only their skipped draws are deleted';
  assert (select count(*) from private.rsvp_changes where user_id = '00000000-0000-0000-0000-00000000000a')
         = current_setting('test.d_owner_changes')::int, 'delete account: removing their RSVPs doesn''t count as the owner''s RSVP changes, '
         || current_setting('test.d_owner_changes') || ' before, ' || (select count(*) from private.rsvp_changes where user_id = '00000000-0000-0000-0000-00000000000a') || ' after';
  -- Sign-in off.
  select * into u from auth.users where id = c_uid;
  assert u.email = 'leaver901@umich.edu' and u.banned_until > now() + interval '99 years' and u.banned_until < 'infinity', 'delete account: email kept, sign-in banned';
  assert not exists (select 1 from auth.sessions where user_id = c_uid), 'delete account: signed out everywhere';
  assert not exists (select 1 from auth.identities where user_id = c_uid and identity_data ?| array['picture', 'avatar_url']), 'delete account: no Google picture link';
  -- Nobody else.
  assert array_to_string(pg_temp.mentions('0000000902'), ' ') = current_setting('test.d_before'), 'delete account: nobody else''s data changed';
  assert (select nickname = 'Nick' and deactivated_at is null from public.profiles where id = '00000000-0000-0000-0000-000000000902'), 'delete account: the bystander is untouched';
  -- Never drawn again, though still in attendance.
  assert array(select e.user_id from private.raffle_eligible(v_event, false, false, false) e) = array['00000000-0000-0000-0000-000000000902']::uuid[],
    'delete account: not in the raffle';
  begin
    insert into public.event_team_members (event_id, user_id, team_id) select v_event, c_uid, id from public.event_teams where event_id = v_event limit 1;
    raise exception 'FAIL: a deleted account was put on a team';
  exception when raise_exception then
    assert sqlerrm = 'That member deleted their account', 'delete account: refused on teams, got: ' || sqlerrm;
  end;
end $$;

-- What officers see afterwards: the same attendance and members; no team spot.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_event uuid := current_setting('test.d_event')::uuid;
  c_uid constant uuid := '00000000-0000-0000-0000-000000000901';
  v_row jsonb; v_placed uuid[];
begin
  assert (select voters = 2 from public.event_poll_results(current_setting('test.d_poll')::uuid)), 'delete account: poll voters still counted';
  assert (select count(*) from public.attendance a join public.profiles p on p.id = a.user_id
           where a.event_id = v_event and p.full_name = 'Test leaver901') = 1, 'delete account: officers still read their attendance by name';
  assert (select total_attendance = 1 and deactivated_at is not null from public.member_attendance where id = c_uid), 'delete account: still in the member list, marked';
  select e into v_row from jsonb_array_elements(public.officer_analytics(null, null) -> 'events') e where e ->> 'id' = v_event::text;
  assert (v_row ->> 'checkins')::int = 2, 'delete account: still counted at the event';
  assert (v_row ->> 'rsvps')::int = 1, 'delete account: their RSVP is gone';
  assert (public.officer_analytics(null, null) #- '{events}')::text = current_setting('test.d_analytics'), 'delete account: every other analytics number is the same';

  assert public.event_teams_overview(v_event)::text not like '%0000000901%', 'delete account: not waiting for a team';
  perform public.set_event_team_count(v_event, 2);
  v_placed := pg_temp.draw(v_event);
  assert v_placed = array['00000000-0000-0000-0000-000000000902']::uuid[], 'delete account: shuffle leaves them out';
  assert public.assign_event_team_newcomers(v_event) = '{}', 'delete account: newcomers leaves them out';
end $$;
reset role;

-- An officer's account is deleted: no longer an officer; what they made, and added, stays theirs.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
select public.owner_delete_account('00000000-0000-0000-0000-000000000903');
reset role;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000903","email":"exofficer903@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert not private.is_officer(), 'delete account: an officer''s old token is no longer an officer''s';
  assert (select count(*) from public.event_codes) = 0, 'delete account: and reads no codes';
end $$;
reset role;
do $$ begin
  assert (select created_by = '00000000-0000-0000-0000-000000000903' from public.events where id = current_setting('test.d_event')::uuid), 'delete account: their event stays';
  assert (select jsonb_agg(to_jsonb(a) order by a.user_id)::text from public.attendance a where a.event_id = current_setting('test.d_event')::uuid)
         = current_setting('test.d_attendance'), 'delete account: attendance they added for others is unchanged';
end $$;
drop function pg_temp.mentions(text);
delete from private.rsvp_changes where user_id = '00000000-0000-0000-0000-00000000000a';

-------------------------------------------------------------------------------
-- RSVP rate limit: 20 changes per 10 minutes, per member
-------------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000902","email":"stays902@umich.edu","role":"authenticated"}', true);
delete from private.rsvp_changes where user_id = '00000000-0000-0000-0000-000000000902';
set local role authenticated;
do $$
declare v_event uuid := current_setting('test.d_event')::uuid;
begin
  -- Going since the setup above: 20 changes end where they started.
  for i in 1..10 loop
    delete from public.event_rsvps where event_id = v_event;
    insert into public.event_rsvps (event_id) values (v_event);
  end loop;
  begin
    delete from public.event_rsvps where event_id = v_event;
    raise exception 'FAIL: 21st RSVP change accepted';
  exception when raise_exception then
    assert sqlerrm = 'rate_limited', 'rsvp limit: the 21st change is refused, got: ' || sqlerrm;
  end;
  assert (select count(*) from public.event_rsvps where event_id = v_event) = 1, 'rsvp limit: the RSVP is unchanged';
end $$;
reset role;

-- Someone else isn't affected.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000b","email":"member@umich.edu","role":"authenticated"}', true);
set local role authenticated;
insert into public.event_rsvps (event_id) values (current_setting('test.d_event')::uuid);
reset role;

-- Ten minutes later they can change it again.
update private.rsvp_changes set changed_at = now() - interval '11 minutes' where user_id = '00000000-0000-0000-0000-000000000902';
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000902","email":"stays902@umich.edu","role":"authenticated"}', true);
set local role authenticated;
delete from public.event_rsvps where event_id = current_setting('test.d_event')::uuid;
insert into public.event_rsvps (event_id) values (current_setting('test.d_event')::uuid);
reset role;
do $$ begin
  assert (select count(*) from private.rsvp_changes where user_id = '00000000-0000-0000-0000-000000000902') = 2,
    'rsvp limit: old times are cleared';
end $$;

-- At the limit, deleting the event or the account still works (cascades don't count).
insert into private.rsvp_changes (user_id) select '00000000-0000-0000-0000-000000000902' from generate_series(1, 20);
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
select public.owner_delete_account('00000000-0000-0000-0000-000000000902');
reset role;
insert into private.rsvp_changes (user_id) select '00000000-0000-0000-0000-00000000000a' from generate_series(1, 20);
select set_config('test.d_empty', gen_random_uuid()::text, true);
insert into public.events (id, title, starts_at, ends_at) values (current_setting('test.d_empty')::uuid, 'Nobody came', now(), now() + interval '1 hour');
insert into public.event_rsvps (event_id, user_id) select current_setting('test.d_empty')::uuid, '00000000-0000-0000-0000-00000000000a'
  where set_config('request.jwt.claims', '', true) is not null;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
delete from public.events where id = current_setting('test.d_empty')::uuid;
reset role;
do $$ begin
  assert (select deactivated_at is not null from public.profiles where id = '00000000-0000-0000-0000-000000000902'), 'rsvp limit: never blocks deleting an account';
  assert not exists (select 1 from public.event_rsvps where event_id = current_setting('test.d_empty')::uuid)
     and not exists (select 1 from public.events where id = current_setting('test.d_empty')::uuid), 'rsvp limit: never blocks deleting an event';
end $$;

-------------------------------------------------------------------------------
-- Attendance protection: attendance and raffle wins can't be deleted, whatever
-- does it; the owner removes a check-in with a reason; every removal is logged;
-- cancelled and archived events
-------------------------------------------------------------------------------
select set_config('request.jwt.claims', '', true);
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-000000000a01', 'came@umich.edu', '{"full_name":"Cam Came"}'),
  ('00000000-0000-0000-0000-000000000a02', 'winner@umich.edu', '{"full_name":"Win Winner"}'),
  ('00000000-0000-0000-0000-000000000a03', 'never@umich.edu', '{"full_name":"Nev Never"}'),
  ('00000000-0000-0000-0000-000000000a04', 'keeper@umich.edu', '{"full_name":"Kee Keeper"}');
do $$
declare
  v_event uuid; v_wheel uuid; v_win uuid; v_empty uuid;
begin
  -- Names come from Google identities only, so set them here.
  update public.profiles set full_name = 'Cam Came' where id = '00000000-0000-0000-0000-000000000a01';
  update public.profiles set full_name = 'Win Winner' where id = '00000000-0000-0000-0000-000000000a02';
  update public.profiles set is_officer = true, full_name = 'Kee Keeper' where id = '00000000-0000-0000-0000-000000000a04';
  insert into public.events (title, starts_at, ends_at, checkin_open) values ('Protected night', now() - interval '1 hour', now() + interval '1 hour', true) returning id into v_event;
  insert into public.events (title, starts_at, ends_at) values ('Rained out', now() - interval '3 hours', now() - interval '1 hour') returning id into v_empty;
  insert into public.attendance (event_id, user_id) values (v_event, '00000000-0000-0000-0000-000000000a01'), (v_event, '00000000-0000-0000-0000-000000000a02');
  insert into public.raffle_wheels (event_id, name) values (v_event, 'Robux') returning id into v_wheel;
  insert into public.raffle_draws (wheel_id, winner_user_id) values (v_wheel, '00000000-0000-0000-0000-000000000a02') returning id into v_win;
  insert into public.raffle_draws (wheel_id, winner_user_id) values (v_wheel, '00000000-0000-0000-0000-000000000a01');
  perform set_config('test.p_event', v_event::text, true);
  perform set_config('test.p_empty', v_empty::text, true);
  perform set_config('test.p_wheel', v_wheel::text, true);
  perform set_config('test.p_win', v_win::text, true);
end $$;

-- Runs a statement and returns its error: 'P0001: message', or 'ok'.
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then return sqlstate || ': ' || sqlerrm;
end $$;

-- As the database owner (SQL editor, dashboard): every way in is refused.
do $$
declare
  v_event text := quote_literal(current_setting('test.p_event'));
  c_no_attendance constant text := 'P0001: Attendance can''t be deleted';
  c_no_win constant text := 'P0001: Raffle wins can''t be deleted';
begin
  assert pg_temp.err('delete from public.attendance where event_id = ' || v_event) = c_no_attendance, 'protect: no direct delete, even by the database owner';
  assert pg_temp.err('delete from public.events where id = ' || v_event) in (c_no_attendance, c_no_win), 'protect: an event with attendance can''t be deleted';
  assert pg_temp.err('delete from auth.users where id = ''00000000-0000-0000-0000-000000000a01''') in (c_no_attendance, c_no_win), 'protect: deleting the user in the dashboard is refused';
  assert pg_temp.err('delete from public.profiles where id = ''00000000-0000-0000-0000-000000000a01''') in (c_no_attendance, c_no_win), 'protect: so is deleting the profile';
  assert pg_temp.err('delete from public.raffle_draws where id = ' || quote_literal(current_setting('test.p_win'))) = c_no_win, 'protect: no direct delete of a win';
  assert pg_temp.err('delete from public.raffle_wheels where id = ' || quote_literal(current_setting('test.p_wheel'))) = c_no_win, 'protect: nor through its wheel';
  assert pg_temp.err('truncate public.attendance cascade') = 'P0001: This table can''t be emptied'
     and pg_temp.err('truncate public.events cascade') like 'P0001:%'
     and pg_temp.err('truncate public.raffle_draws') like 'P0001:%', 'protect: nor by emptying the tables';
  assert (select count(*) from public.attendance where event_id = current_setting('test.p_event')::uuid) = 2
     and (select count(*) from public.raffle_draws where wheel_id = current_setting('test.p_wheel')::uuid) = 2
     and exists (select 1 from auth.users where id = '00000000-0000-0000-0000-000000000a01'), 'protect: refusals undo everything';
  -- Someone who never came can still be deleted.
  assert pg_temp.err('delete from auth.users where id = ''00000000-0000-0000-0000-000000000a03''') = 'ok', 'protect: a user with no attendance or wins can go';
end $$;

-- The API roles.
do $$ begin
  assert not has_table_privilege('authenticated', 'public.attendance', 'delete'), 'protect: no delete grant on attendance';
  assert not has_function_privilege('anon', 'public.owner_remove_checkin(uuid, uuid, text)', 'execute')
     and not has_function_privilege('anon', 'public.owner_event_audit_log(uuid)', 'execute')
     and not has_function_privilege('authenticated', 'private.remove_attendance(uuid, uuid, text, text)', 'execute'), 'protect: function grants';
  assert not has_table_privilege('authenticated', 'private.audit_log', 'select')
     and not has_table_privilege('service_role', 'private.audit_log', 'select, insert, update, delete, truncate'), 'audit: no API role touches the table';
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000a04","email":"keeper@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_event text := quote_literal(current_setting('test.p_event'));
begin
  assert pg_temp.err('delete from public.attendance where event_id = ' || v_event) like '42501:%', 'protect: officers can''t delete a check-in';
  assert pg_temp.err('delete from public.events where id = ' || v_event) like 'P0001:%', 'protect: officers can''t delete an event with attendance';
  assert pg_temp.err('select public.owner_remove_checkin(' || v_event || ', ''00000000-0000-0000-0000-000000000a01'', ''Not here'')') like '42501:%', 'protect: officers can''t remove a check-in';
  assert pg_temp.err('select * from public.owner_event_audit_log(' || v_event || ')') like '42501:%', 'audit: officers can''t read it';
  -- "Not here" before the winner is notified still works; it's logged below.
  perform public.skip_raffle_draw(current_setting('test.p_win')::uuid);
end $$;
reset role;

-- The owner, with a reason.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000000a","email":"officer@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  v_event uuid := current_setting('test.p_event')::uuid;
  v_call text := 'select public.owner_remove_checkin(' || quote_literal(v_event) || ', %L, %L)';
  c_cam constant text := '00000000-0000-0000-0000-000000000a01';
  v_log record;
begin
  assert pg_temp.err(format(v_call, c_cam, null)) like '22023:%', 'protect: a reason is required';
  assert pg_temp.err(format(v_call, c_cam, '     x   ')) like '22023:%', 'protect: spaces don''t count';
  assert pg_temp.err(format(v_call, c_cam, repeat('x', 301))) like '22023:%', 'protect: 300 characters at most';
  assert pg_temp.err(format(v_call, '00000000-0000-0000-0000-00000000000c', 'Not here')) like 'P0002:%', 'protect: no such check-in';
  assert (select count(*) from public.owner_event_audit_log(v_event)) = 1, 'audit: refusals aren''t logged; the skip is';
  assert pg_temp.err(format(v_call, c_cam, E'  Shared the code,\n wasn''t in the room ')) = 'ok', 'protect: the owner removes a check-in';
  assert not exists (select 1 from public.attendance where event_id = v_event and user_id = c_cam::uuid), 'protect: it''s gone';
  assert (select count(*) from public.attendance where event_id = v_event) = 1, 'protect: only that one';
  select * into v_log from public.owner_event_audit_log(v_event) limit 1;
  assert v_log.action = 'checkin_removed' and v_log.member = 'Cam Came' and v_log.uniqname = 'came'
     and v_log.reason = 'Shared the code, wasn''t in the room' and v_log.at is not null, 'audit: who, what and why';
  select * into v_log from public.owner_event_audit_log(v_event) offset 1;
  assert v_log.action = 'raffle_win_skipped' and v_log.member = 'Win Winner' and v_log.actor = 'Kee Keeper' and v_log.wheel = 'Robux', 'audit: a skipped win is logged, with who skipped it';

  -- A manual entry has its own undo, also logged; the reasoned removal refuses it.
  perform public.owner_add_attendance(v_event, c_cam::uuid);
  assert pg_temp.err(format(v_call, c_cam, 'Not here')) like 'P0001:%', 'protect: owner_remove_checkin is for real check-ins';
  assert public.owner_remove_attendance(v_event, c_cam::uuid) = 'removed', 'protect: a manual entry is still undone';
  assert (select action from public.owner_event_audit_log(v_event) limit 1) = 'manual_entry_removed', 'audit: undoing a manual entry is logged';
end $$;
reset role;
do $$ begin
  assert coalesce(current_setting('robloxatum.removing_attendance', true), '') = '', 'protect: the pass is used up';
  assert pg_temp.err('delete from public.attendance where event_id = ' || quote_literal(current_setting('test.p_event'))) like 'P0001:%', 'protect: the rest is still protected in the same transaction';
  assert (select actor_id = '00000000-0000-0000-0000-00000000000a' and details -> 'attendance' ->> 'checked_in_at' is not null
            from private.audit_log where action = 'checkin_removed'), 'audit: keeps who did it and the removed row';
  assert pg_temp.err('update private.audit_log set reason = ''nothing happened''') like 'P0001:%'
     and pg_temp.err('delete from private.audit_log') like 'P0001:%'
     and pg_temp.err('truncate private.audit_log') like 'P0001:%', 'audit: append only, even for the database owner';
end $$;

-- Cancelled and archived events. An officer cancels: check-in closes and stays closed.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000a04","email":"keeper@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_event uuid := current_setting('test.p_event')::uuid;
begin
  assert pg_temp.err('update public.events set state = ''gone'' where id = ' || quote_literal(v_event)) like '23514:%', 'state: only the three';
  perform set_config('test.p_analytics', (public.officer_analytics(null, null) ->> 'checkins_all_time'), true);
  assert public.officer_analytics(null, null) -> 'events' @> jsonb_build_array(jsonb_build_object('title', 'Rained out')), 'state: an active event is in analytics';
  update public.events set state = 'cancelled' where id in (v_event, current_setting('test.p_empty')::uuid);
  assert not public.set_checkin_open(v_event, true), 'state: check-in can''t be opened on a cancelled event';
  assert not public.officer_analytics(null, null) -> 'events' @> jsonb_build_array(jsonb_build_object('title', 'Rained out')), 'state: cancelled with nobody there: not in analytics';
  assert public.officer_analytics(null, null) -> 'events' @> jsonb_build_array(jsonb_build_object('title', 'Protected night')), 'state: cancelled with attendance still counts';
end $$;
reset role;
select set_config('test.p_code', (select code from public.event_codes where event_id = current_setting('test.p_event')::uuid), true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000a01","email":"came@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$
declare v_event text := quote_literal(current_setting('test.p_event'));
begin
  assert public.check_in(current_setting('test.p_code')) ->> 'status' = 'closed', 'state: no check-in to a cancelled event';
  assert pg_temp.err('insert into public.event_rsvps (event_id) values (' || v_event || ')') like '42501:%', 'state: no RSVP to a cancelled event';
  assert exists (select 1 from public.events where id = current_setting('test.p_event')::uuid and state = 'cancelled'), 'state: a cancelled event is still public';
end $$;
reset role;
update public.events set state = 'archived' where id = current_setting('test.p_event')::uuid;
set local role authenticated;
do $$ begin
  assert not exists (select 1 from public.events where id = current_setting('test.p_event')::uuid), 'state: archived is hidden from members who weren''t there';
  update public.events set state = 'active' where id = current_setting('test.p_event')::uuid;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000a02","email":"winner@umich.edu","role":"authenticated"}', true);
do $$ begin
  assert exists (select 1 from public.events where id = current_setting('test.p_event')::uuid and state = 'archived'), 'state: someone who attended still sees it (and members can''t un-archive it)';
end $$;
reset role;
set local role anon;
do $$ begin
  assert not exists (select 1 from public.events where id = current_setting('test.p_event')::uuid), 'state: archived is hidden from visitors';
  assert exists (select 1 from public.events where id = current_setting('test.p_empty')::uuid and state = 'cancelled'), 'state: visitors see that an event is cancelled';
end $$;
reset role;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000a04","email":"keeper@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  assert exists (select 1 from public.events where id = current_setting('test.p_event')::uuid), 'state: officers see archived events';
  assert public.officer_analytics(null, null) ->> 'checkins_all_time' = current_setting('test.p_analytics')
     and public.officer_analytics(null, null) -> 'events' @> jsonb_build_array(jsonb_build_object('title', 'Protected night')), 'state: archived attendance still counts';
  -- Nobody attended: it can still be deleted.
  delete from public.events where id = current_setting('test.p_empty')::uuid;
  assert not exists (select 1 from public.events where id = current_setting('test.p_empty')::uuid), 'protect: an event nobody attended can be deleted';
end $$;
reset role;
drop function pg_temp.err(text);

-------------------------------------------------------------------------------
-- Members pick their own team: only checked in, only while live and unlocked;
-- limits and officer spreading respected; never who is on another team
-------------------------------------------------------------------------------
select set_config('request.jwt.claims', '', true);
insert into auth.users (id, email, raw_user_meta_data)
  select ('00000000-0000-0000-0000-000000000b0' || i)::uuid, 'pick' || i || '@umich.edu', '{"full_name":"Pick Person"}' from generate_series(1, 6) i;
create function pg_temp.pick(p_who int, p_team int) returns text language plpgsql as $$
declare v_hint text;
begin
  perform set_config('request.jwt.claims', format('{"sub":"00000000-0000-0000-0000-000000000b0%s","email":"pick%s@umich.edu","role":"authenticated"}', p_who, p_who), true);
  begin
    perform public.join_event_team(current_setting('test.j_event')::uuid,
    case when p_team is not null then (string_to_array(current_setting('test.j_teams'), ','))[p_team]::uuid end);
    return 'ok';
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
    return coalesce(nullif(v_hint, ''), sqlstate);
  end;
end $$;
do $$
declare v_e uuid;
begin
  -- 5 and 6 are officers; 4 isn't checked in.
  update public.profiles set is_officer = true where id in ('00000000-0000-0000-0000-000000000b05', '00000000-0000-0000-0000-000000000b06');
  insert into public.events (title, starts_at, ends_at) values ('Pick night', now() - interval '1 hour', now() + interval '1 hour') returning id into v_e;
  perform set_config('test.j_event', v_e::text, true);
  insert into public.attendance (event_id, user_id) select v_e, ('00000000-0000-0000-0000-000000000b0' || i)::uuid from unnest(array[1, 2, 3, 5, 6]) i;
  insert into public.event_teams (event_id, position, name, color, max_size, url) values
    (v_e, 0, 'Red', '#ef4444', 1, 'https://www.roblox.com/share?code=secret-red'), (v_e, 1, 'Blue', '#3b82f6', null, null), (v_e, 2, 'Green', '#22c55e', null, null);
  insert into public.event_team_settings (event_id) values (v_e);
  perform set_config('test.j_teams', (select string_agg(id::text, ',' order by position) from public.event_teams where event_id = v_e), true);
  assert not has_function_privilege('anon', 'public.join_event_team(uuid, uuid)', 'execute')
     and not has_function_privilege('anon', 'public.event_teams_to_join(uuid)', 'execute'), 'pick: signed-in only';
end $$;
set local role authenticated;
do $$
declare v_seen jsonb; v_e uuid := current_setting('test.j_event')::uuid;
begin
  assert pg_temp.pick(4, 2) = '42501', 'pick: only members checked in';
  assert pg_temp.pick(1, 1) = 'ok', 'pick: join a team with room';
  assert pg_temp.pick(1, 1) = 'ok', 'pick: joining your own full team changes nothing';
  assert pg_temp.pick(2, 1) = 'full', 'pick: a full team is refused';
  assert (select team_name from public.my_event_teams() where event_id = v_e) is null, 'pick: a refusal places nobody';
  v_seen := public.event_teams_to_join(v_e);
  assert v_seen -> 'blocked' = 'null'::jsonb and v_seen -> 'team_id' = 'null'::jsonb and v_seen -> 'teams' -> 0 ->> 'blocked' = 'full'
     and (v_seen -> 'teams' -> 0 ->> 'size')::int = 1 and v_seen -> 'teams' -> 1 -> 'blocked' = 'null'::jsonb, 'pick: sizes, limits and which are open';
  assert (select array_agg(k order by k) from jsonb_object_keys(v_seen -> 'teams' -> 0) k) = array['blocked', 'color', 'id', 'max_size', 'name', 'size']
     and v_seen::text !~ 'secret-red' and v_seen::text !~ 'Pick', 'pick: never who is on a team, or its link';
  assert pg_temp.pick(2, 2) = 'ok' and pg_temp.pick(2, 3) = 'ok', 'pick: switch';
  assert (select team_name from public.my_event_teams() where event_id = v_e) = 'Green', 'pick: on the new team only';
  assert pg_temp.pick(2, null) = 'ok', 'pick: leave';
  assert (select team_id from public.my_event_teams() where event_id = v_e) is null, 'pick: on no team after leaving';
  assert pg_temp.pick(1, null) = 'ok' and pg_temp.pick(3, 1) = 'ok', 'pick: leaving frees the spot';
  assert pg_temp.pick(5, 2) = 'officers_out', 'pick: officers can''t while officers aren''t included';
end $$;
reset role;
update public.event_team_settings set include_officers = true where event_id = current_setting('test.j_event')::uuid;
set local role authenticated;
do $$ begin
  assert pg_temp.pick(5, 2) = 'ok', 'pick: an officer joins when officers are included';
  assert pg_temp.pick(6, 2) = 'officer_spread', 'pick: no second officer while an open team has none';
  assert pg_temp.pick(6, 1) = 'full', 'pick: officers respect limits too';
  assert pg_temp.pick(6, 3) = 'ok', 'pick: the open team without an officer (a full team doesn''t count)';
  assert pg_temp.pick(6, 2) = 'officer_spread' and pg_temp.pick(5, 3) = 'officer_spread', 'pick: switching keeps them spread';
  assert pg_temp.pick(2, 2) = 'ok', 'pick: members aren''t held to the officer rule';
end $$;
reset role;
update public.event_team_settings set locked = true where event_id = current_setting('test.j_event')::uuid;
set local role authenticated;
do $$ begin
  assert pg_temp.pick(2, 3) = 'locked' and pg_temp.pick(2, null) = 'locked', 'pick: locked: no joining, switching or leaving';
end $$;
reset role;
update public.event_team_settings set locked = false where event_id = current_setting('test.j_event')::uuid;
update public.events set starts_at = now() + interval '10 minutes' where id = current_setting('test.j_event')::uuid;
set local role authenticated;
do $$ begin assert pg_temp.pick(2, 3) = 'not_started', 'pick: not before the start'; end $$;
reset role;
update public.events set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 minute' where id = current_setting('test.j_event')::uuid;
set local role authenticated;
do $$ begin assert pg_temp.pick(2, 3) = 'ended' and pg_temp.pick(2, null) = 'ended', 'pick: not after the end'; end $$;
reset role;
update public.events set ends_at = now() + interval '1 hour', state = 'cancelled' where id = current_setting('test.j_event')::uuid;
set local role authenticated;
do $$ begin assert pg_temp.pick(2, 3) = 'ended', 'pick: not at a cancelled event'; end $$;
reset role;
update public.events set state = 'active' where id = current_setting('test.j_event')::uuid;
delete from private.rsvp_changes where user_id = '00000000-0000-0000-0000-000000000b02';
set local role authenticated;
do $$ begin
  for i in 1..20 loop assert pg_temp.pick(2, 2 + i % 2) = 'ok', 'pick: 20 changes are fine'; end loop;
  assert pg_temp.pick(2, null) = 'rate_limited', 'pick: the 21st in 10 minutes is refused';
  assert pg_temp.pick(3, 2) = 'ok', 'pick: other members aren''t affected';
end $$;
reset role;
drop function pg_temp.pick(int, int);

-- backup_reader: reads what a restore needs past row level security, and changes nothing.
set local role backup_reader;
do $$
declare q text;
begin
  assert (select count(*) from public.attendance) > 0 and (select count(*) from private.audit_log) > 0
     and (select count(*) from storage.objects) >= 0 and (select count(*) from supabase_migrations.schema_migrations) >= 0, 'backup_reader reads';
  assert (select count(*) from private.backup_auth_rows('users')) > 0
     and (select count(*) from private.backup_auth_rows('identities')) >= 0, 'backup_reader reads users and identities';
  foreach q in array array[
    'select 1 from auth.sessions', 'select 1 from auth.refresh_tokens', 'select 1 from realtime.messages',
    'select private.backup_auth_rows(''sessions'')', 'select private.backup_auth_rows(''refresh_tokens'')', 'select private.backup_auth_rows(null)'
  ] loop
    begin
      execute q;
      raise exception 'FAIL: backup_reader ran %', q;
    exception when insufficient_privilege then null; end;
  end loop;
end $$;
reset role;
do $$ begin
  assert not exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('public', 'private') and c.relkind in ('r', 'p') and not has_table_privilege('backup_reader', c.oid, 'select')
  ), 'backup_reader reads every club table';
  assert not exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('public', 'private', 'auth', 'storage', 'supabase_migrations') and c.relkind in ('r', 'p')
       and has_table_privilege('backup_reader', c.oid, 'insert, update, delete, truncate')
  ), 'backup_reader can''t change any table';
  assert not has_table_privilege('backup_reader', 'auth.sessions', 'select')
     and not has_table_privilege('backup_reader', 'auth.refresh_tokens', 'select'), 'backup_reader can''t read sessions or tokens';
  assert not has_function_privilege('authenticated', 'private.backup_auth_rows(text)', 'execute')
     and not has_function_privilege('anon', 'private.backup_auth_rows(text)', 'execute')
     and not has_function_privilege('service_role', 'private.backup_auth_rows(text)', 'execute'), 'only backup_reader can call backup_auth_rows';
  assert (select rolbypassrls and not rolsuper and not rolcreaterole from pg_roles where rolname = 'backup_reader')
     and not exists (select 1 from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname = 'backup_reader'), 'backup_reader has no other powers';
end $$;

-- Cancelled or archived while it's on: no game links and no team card, for anyone checked in.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-000000000c01', 'linkmember@umich.edu', '{"full_name":"Link Member"}');
insert into public.profiles (id, uniqname, full_name)
  select id, 'linkmember', 'Link Member' from auth.users where id = '00000000-0000-0000-0000-000000000c01'
  on conflict (id) do nothing;
do $$
declare v_e uuid; v_t uuid;
begin
  insert into public.events (title, starts_at, ends_at) values ('Cancel me', now() - interval '1 hour', now() + interval '1 hour') returning id into v_e;
  insert into public.attendance (event_id, user_id) values (v_e, '00000000-0000-0000-0000-000000000c01');
  insert into public.event_game_servers (event_id, url, label) values (v_e, 'https://www.roblox.com/share?code=abc123&type=Server', 'Server 1');
  perform set_config('test.x_event', v_e::text, true);
end $$;
create function pg_temp.links_seen() returns int language sql as $$
  select (select count(*) from public.event_game_servers where event_id = current_setting('test.x_event')::uuid)::int
       + (select count(*) from public.my_event_teams())::int
$$;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000c01","email":"linkmember@umich.edu","role":"authenticated"}', true);
set local role authenticated;
do $$ begin assert pg_temp.links_seen() = 2, 'cancelled: the link and event show while it is on'; end $$;
reset role;
update public.events set state = 'cancelled' where id = current_setting('test.x_event')::uuid;
set local role authenticated;
do $$ begin assert pg_temp.links_seen() = 0, 'cancelled: no links, no team card'; end $$;
reset role;
update public.events set state = 'archived' where id = current_setting('test.x_event')::uuid;
set local role authenticated;
do $$ begin assert pg_temp.links_seen() = 0, 'archived: no links, no team card'; end $$;
reset role;
update public.events set state = 'active' where id = current_setting('test.x_event')::uuid;
set local role authenticated;
do $$ begin assert pg_temp.links_seen() = 2, 'restored: the links are back'; end $$;
reset role;

-- Who is still here (event_presence). Attendance never changes.
insert into auth.users (id, email, raw_user_meta_data)
  select ('00000000-0000-0000-0000-000000000d0' || i)::uuid, 'here' || i || '@umich.edu', jsonb_build_object('full_name', 'Here ' || i)
    from generate_series(1, 5) i;
insert into public.profiles (id, uniqname, full_name)
  select id, split_part(email, '@', 1), 'Here Person' from auth.users where email like 'here_@umich.edu'
  on conflict (id) do nothing;
update public.profiles set is_officer = true where uniqname = 'here5';
do $$
declare v_e uuid;
begin
  insert into public.events (title, starts_at, ends_at) values ('Still here', now() - interval '2 hours', now() + interval '1 hour') returning id into v_e;
  insert into public.attendance (event_id, user_id, checked_in_at)
    select v_e, id, now() - interval '1 hour' from public.profiles where uniqname in ('here1', 'here2', 'here3', 'here4');
  perform set_config('test.h_event', v_e::text, true);
end $$;
create function pg_temp.h_event() returns uuid language sql as $$ select current_setting('test.h_event')::uuid $$;
create function pg_temp.h_user(i int) returns uuid language sql as $$ select ('00000000-0000-0000-0000-000000000d0' || i)::uuid $$;
create function pg_temp.h_as(i int) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', pg_temp.h_user(i), 'email', 'here' || i || '@umich.edu', 'role', 'authenticated')::text, true)
$$;
create function pg_temp.h_refused(q text) returns text language plpgsql as $$
begin execute q; return null; exception when others then return sqlstate; end $$;
create function pg_temp.h_on_team(i int) returns boolean language sql security definer as $$
  select exists (select 1 from public.event_team_members where event_id = pg_temp.h_event() and user_id = pg_temp.h_user(i))
$$;

select pg_temp.h_as(1);
set local role authenticated;
do $$ begin
  assert pg_temp.h_refused('select 1 from public.event_presence') = '42501', 'presence: members can''t read the table';
  assert pg_temp.h_refused('select 1 from public.event_roll_calls') = '42501', 'presence: members can''t read roll calls';
  assert pg_temp.h_refused(format('select public.start_roll_call(%L)', pg_temp.h_event())) = '42501', 'presence: members can''t start a roll call';
  assert pg_temp.h_refused(format('select public.end_roll_call(%L)', pg_temp.h_event())) = '42501', 'presence: members can''t end one';
  assert pg_temp.h_refused(format('select public.clear_roll_call(%L)', pg_temp.h_event())) = '42501', 'presence: members can''t clear one';
  assert pg_temp.h_refused(format('select public.mark_no_answer_left(%L)', pg_temp.h_event())) = '42501', 'presence: members can''t mark others';
  assert pg_temp.h_refused(format('select public.set_event_presence(%L, %L, ''left'')', pg_temp.h_event(), pg_temp.h_user(2))) = '42501', 'presence: members can''t mark one other';
  assert pg_temp.h_refused(format('select public.event_presence_overview(%L)', pg_temp.h_event())) = '42501', 'presence: members can''t see who is here';
  assert pg_temp.h_refused(format('select public.set_event_team_server(%L, null, ''x'')', gen_random_uuid())) = '42501', 'presence: members can''t set a host';
  assert (select state from public.my_event_presence() where event_id = pg_temp.h_event()) = 'unknown', 'presence: nothing said yet';
end $$;
reset role;

-- An officer sets up two teams and draws; then 2 leaves, comes back, and 3 is marked as left.
select pg_temp.h_as(5);
set local role authenticated;
select public.set_event_team_count(pg_temp.h_event(), 2);
select public.shuffle_event_teams(pg_temp.h_event());
reset role;
create temp table h_team as select team_id from public.event_team_members where event_id = pg_temp.h_event() and user_id = pg_temp.h_user(2);
select pg_temp.h_as(2);
set local role authenticated;
select public.set_my_presence(pg_temp.h_event(), false);
do $$ begin
  assert not pg_temp.h_on_team(2), 'left: off the team';
  assert (select team_id from public.my_event_teams() where event_id = pg_temp.h_event()) is null, 'left: no team card';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.attendance where event_id = pg_temp.h_event()) = 4, 'left: attendance is unchanged';
  assert not exists (select 1 from private.raffle_eligible(pg_temp.h_event(), false, false, false) where user_id = pg_temp.h_user(2)), 'left: not in raffles';
  assert private.team_pick_blocked(pg_temp.h_event(), pg_temp.h_user(2)) = 'left', 'left: can''t pick a team';
end $$;
select pg_temp.h_as(5);
set local role authenticated;
do $$ begin
  assert (public.event_presence_overview(pg_temp.h_event()) ->> 'here')::int = 3, 'left: 3 here';
  assert (public.event_presence_overview(pg_temp.h_event()) ->> 'checked_in')::int = 4, 'left: of 4 checked in';
  assert pg_temp.h_refused(format('select public.move_event_team_member(%L, %L, (select (t ->> ''id'')::uuid from jsonb_array_elements(public.event_teams_overview(%L) -> ''teams'') t limit 1), true)',
    pg_temp.h_event(), pg_temp.h_user(2), pg_temp.h_event())) = 'P0001', 'left: an officer can''t put them on a team either';
end $$;
reset role;
select pg_temp.h_as(2);
set local role authenticated;
select public.set_my_presence(pg_temp.h_event(), true);
reset role;
do $$ begin
  assert (select team_id from public.event_team_members where event_id = pg_temp.h_event() and user_id = pg_temp.h_user(2)) = (select team_id from h_team), 'back: on the same team';
  assert exists (select 1 from private.raffle_eligible(pg_temp.h_event(), false, false, false) where user_id = pg_temp.h_user(2)), 'back: in raffles';
end $$;

-- Roll call: only 1 answers; 2 (marked here before it), 3 and 4 don't.
update public.event_presence set set_at = now() - interval '30 minutes' where event_id = pg_temp.h_event();
select pg_temp.h_as(5);
set local role authenticated;
select public.start_roll_call(pg_temp.h_event());
do $$ begin
  assert pg_temp.h_refused(format('select public.start_roll_call(%L)', pg_temp.h_event())) = 'P0001', 'roll call: one at a time';
  assert (public.event_presence_overview(pg_temp.h_event()) ->> 'answered')::int = 0, 'roll call: nobody has answered';
  perform public.update_event_team_settings(pg_temp.h_event(), p_locked => false);
  assert pg_temp.h_refused(format('select public.shuffle_event_teams(%L)', pg_temp.h_event())) = 'P0001', 'roll call: no draw while it runs';
end $$;
reset role;
select pg_temp.h_as(1);
set local role authenticated;
do $$ begin
  assert (select state = 'waiting' and roll_call_ends_in between 1 and 180 from public.my_event_presence() where event_id = pg_temp.h_event()), 'roll call: asked';
  perform public.set_my_presence(pg_temp.h_event(), true);
  assert (select state from public.my_event_presence() where event_id = pg_temp.h_event()) = 'here', 'roll call: answered';
end $$;
reset role;
select pg_temp.h_as(5);
set local role authenticated;
select public.end_roll_call(pg_temp.h_event());
select public.shuffle_event_teams(pg_temp.h_event());
do $$ begin
  assert pg_temp.h_on_team(1) and not (pg_temp.h_on_team(2) or pg_temp.h_on_team(3) or pg_temp.h_on_team(4)), 'roll call: only who answered is drawn';
  assert cardinality(public.assign_event_team_newcomers(pg_temp.h_event())) = 0, 'roll call: nor placed as a newcomer';
  -- Here, by an officer; then auto-assign places a late answer.
  perform public.set_event_presence(pg_temp.h_event(), pg_temp.h_user(3), 'here');
  assert cardinality(public.assign_event_team_newcomers(pg_temp.h_event())) = 1, 'marked here: placed';
  perform public.update_event_team_settings(pg_temp.h_event(), p_auto_assign => true);
  assert not pg_temp.h_on_team(4), 'no answer: not auto-assigned';
end $$;
reset role;
select pg_temp.h_as(4);
set local role authenticated;
select public.set_my_presence(pg_temp.h_event(), true);
do $$ begin assert pg_temp.h_on_team(4), 'late answer: auto-assigned'; end $$;
reset role;
select pg_temp.h_as(5);
set local role authenticated;
do $$ begin
  assert public.mark_no_answer_left(pg_temp.h_event()) = 1, 'the one who never answered is marked as left';
  assert (public.event_presence_overview(pg_temp.h_event()) -> 'states' ->> pg_temp.h_user(2)::text) = 'left', 'that is 2';
  perform public.set_event_presence(pg_temp.h_event(), pg_temp.h_user(2), null);
  perform public.clear_roll_call(pg_temp.h_event());
  assert (public.event_presence_overview(pg_temp.h_event()) -> 'states' ->> pg_temp.h_user(2)::text) = 'unknown', 'undone';
end $$;
reset role;
-- A deleted account leaves no marker; the event being over stops members marking themselves.
update public.profiles set deactivated_at = now() where id = pg_temp.h_user(1);
do $$ begin
  assert not exists (select 1 from public.event_presence where user_id = pg_temp.h_user(1)), 'deleted account: no marker';
  assert (select count(*) from public.attendance where event_id = pg_temp.h_event()) = 4, 'attendance still unchanged';
end $$;
update public.events set ends_at = now() - interval '1 minute' where id = pg_temp.h_event();
select pg_temp.h_as(3);
set local role authenticated;
do $$ begin
  assert pg_temp.h_refused(format('select public.set_my_presence(%L, false)', pg_temp.h_event())) = 'P0001', 'over: no marking yourself';
end $$;
reset role;

-- Audit log: one row per action. The rotating code. Who made an event.
-- 1 owner, 2 officer, 3-5 members.
create function pg_temp.k_user(n int) returns uuid language sql as $$ select ('00000000-0000-0000-0000-000000000e0' || n)::uuid $$;
create function pg_temp.k_as(n int) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.k_user(n), 'email', 'kuser' || n || '@umich.edu', 'role', 'authenticated')::text, true)
$$;
create function pg_temp.k_err(q text) returns text language plpgsql as $$
begin execute q; return 'ok'; exception when others then return sqlstate; end $$;
insert into auth.users (id, email, raw_user_meta_data)
  select pg_temp.k_user(n), 'kuser' || n || '@umich.edu', jsonb_build_object('full_name', 'K User ' || n) from generate_series(1, 5) n;
insert into public.profiles (id, uniqname, full_name)
  select pg_temp.k_user(n), 'kuser' || n, 'K User ' || n from generate_series(1, 5) n on conflict (id) do nothing;
insert into auth.identities (provider_id, user_id, identity_data, provider)
  select 'k' || n, pg_temp.k_user(n), jsonb_build_object('full_name', 'K User ' || n, 'email', 'kuser' || n || '@umich.edu'), 'google' from generate_series(1, 5) n;
update public.profiles set is_officer = true, is_owner = true where id = pg_temp.k_user(1);
update public.profiles set is_officer = true where id = pg_temp.k_user(2);

select pg_temp.k_as(2);
set local role authenticated;
do $$
declare v_e uuid;
begin
  insert into public.events (title, starts_at, ends_at, checkin_open, created_by)
  values ('Code night', now() - interval '1 hour', now() + interval '1 hour', true, pg_temp.k_user(1)) returning id into v_e;
  assert (select created_by from public.events where id = v_e) = pg_temp.k_user(2), 'created_by is the caller, whatever they send';
  update public.events set created_by = pg_temp.k_user(1), location = 'Room' where id = v_e;
  assert (select created_by from public.events where id = v_e) = pg_temp.k_user(2), 'created_by never changes';
  perform set_config('test.k_event', v_e::text, true);
end $$;
reset role;
create function pg_temp.k_event() returns uuid language sql as $$ select current_setting('test.k_event')::uuid $$;
create function pg_temp.k_code() returns text language sql as $$ select code from public.event_codes where event_id = pg_temp.k_event() $$;

-- Rotation.
do $$ begin
  assert not has_function_privilege('anon', 'public.present_event_code(uuid)', 'execute')
     and not has_table_privilege('authenticated', 'private.past_event_codes', 'select'), 'codes: closed to visitors';
  perform set_config('test.k_code1', pg_temp.k_code(), true);
end $$;
select pg_temp.k_as(3);
set local role authenticated;
do $$ begin
  assert pg_temp.k_err(format('select * from public.present_event_code(%L)', pg_temp.k_event())) = '42501', 'codes: members can''t ask for it';
end $$;
reset role;
select pg_temp.k_as(2);
set local role authenticated;
do $$ declare r record; begin
  select * into r from public.present_event_code(pg_temp.k_event());
  assert r.code = current_setting('test.k_code1') and r.seconds_left between 1 and 60, 'codes: a fresh code stays';
end $$;
reset role;
update public.event_codes set issued_at = now() - interval '61 seconds' where event_id = pg_temp.k_event();
update public.events set checkin_open = false where id = pg_temp.k_event();
set local role authenticated;
do $$ begin
  assert (select code from public.present_event_code(pg_temp.k_event())) = current_setting('test.k_code1'), 'codes: no rotation while check-in is closed';
end $$;
reset role;
update public.events set checkin_open = true where id = pg_temp.k_event();
set local role authenticated;
do $$ declare a text; begin
  select code into a from public.present_event_code(pg_temp.k_event());
  assert a <> current_setting('test.k_code1'), 'codes: a minute old: replaced';
  assert (select code from public.present_event_code(pg_temp.k_event())) = a, 'codes: a second screen shows the same one';
  perform set_config('test.k_code2', a, true);
end $$;
reset role;
update private.past_event_codes set retired_at = now() - interval '179 seconds' where event_id = pg_temp.k_event();
select pg_temp.k_as(3);
set local role authenticated;
do $$ begin
  assert public.check_in(current_setting('test.k_code1')) ->> 'status' = 'ok', 'codes: a replaced code still works for 3 minutes';
end $$;
reset role;
update private.past_event_codes set retired_at = now() - interval '181 seconds' where event_id = pg_temp.k_event();
select pg_temp.k_as(4);
set local role authenticated;
do $$ begin
  assert public.check_in(current_setting('test.k_code1')) ->> 'status' = 'code_changed', 'codes: then it doesn''t';
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from public.attendance where event_id = pg_temp.k_event() and user_id = pg_temp.k_user(4)), 'codes: nobody checked in with it';
  assert not exists (select 1 from private.checkin_failures where user_id = pg_temp.k_user(4)), 'codes: and it isn''t a wrong guess';
end $$;
set local role authenticated;
do $$ begin
  assert public.check_in(current_setting('test.k_code2')) ->> 'status' = 'ok', 'codes: the new one works';
end $$;
reset role;
-- "New code" stops every code before it at once.
select pg_temp.k_as(2);
set local role authenticated;
select public.regenerate_event_code(pg_temp.k_event());
reset role;
select pg_temp.k_as(5);
set local role authenticated;
do $$ begin
  assert public.check_in(current_setting('test.k_code1')) ->> 'status' = 'invalid_code'
     and public.check_in(current_setting('test.k_code2')) ->> 'status' = 'invalid_code', 'codes: a replaced code stops at once';
end $$;
reset role;
-- An archived event's code says nothing about it.
do $$ begin perform set_config('test.k_code3', pg_temp.k_code(), true); end $$;
update public.events set state = 'archived' where id = pg_temp.k_event();
set local role authenticated;
do $$ declare r jsonb := public.check_in(current_setting('test.k_code3')); begin
  assert r = '{"status": "invalid_code", "event_title": null, "event": null}'::jsonb, 'codes: archived events stay hidden';
end $$;
reset role;
update public.events set state = 'active', checkin_open = true where id = pg_temp.k_event();

-- The log.
create temp table k_seen as select coalesce(max(id), 0) as id from private.audit_log;
grant select, update on k_seen to authenticated;
-- The actions since the last look, oldest first.
create function pg_temp.k_new() returns text[] language plpgsql security definer as $$
declare v text[];
begin
  select coalesce(array_agg(l.action order by l.id), '{}') into v from private.audit_log l where l.id > (select id from k_seen);
  update k_seen set id = (select coalesce(max(l.id), 0) from private.audit_log l);
  return v;
end $$;
select pg_temp.k_as(1);
set local role authenticated;
do $$ begin
  perform public.set_officer(pg_temp.k_user(3), true);
  perform public.set_officer(pg_temp.k_user(3), true);
  assert pg_temp.k_new() = array['officer_added'], 'log: made an officer, once';
  perform public.set_officer(pg_temp.k_user(3), false);
  assert pg_temp.k_new() = array['officer_removed'], 'log: no longer an officer';
  assert public.owner_add_attendance(pg_temp.k_event(), pg_temp.k_user(5)) = 'added'
     and public.owner_add_attendance(pg_temp.k_event(), pg_temp.k_user(5)) = 'already_attended', 'log: adds by hand';
  assert pg_temp.k_new() = array['manual_entry_added'], 'log: attendance added by hand, once';
end $$;
reset role;
select pg_temp.k_as(2);
set local role authenticated;
do $$ declare e uuid := pg_temp.k_event(); begin
  perform public.set_event_presence(e, pg_temp.k_user(3), 'left');
  perform public.set_event_presence(e, pg_temp.k_user(3), 'left');
  perform public.set_event_presence(e, pg_temp.k_user(3), 'here');
  perform public.set_event_presence(e, pg_temp.k_user(3), null);
  assert pg_temp.k_new() = array['marked_left', 'marked_here', 'mark_cleared'], 'log: officers'' marks, only real changes';
  perform public.start_roll_call(e);
  perform public.end_roll_call(e);
end $$;
reset role;
-- Everyone checked in before it started.
update public.attendance set checked_in_at = now() - interval '10 minutes' where event_id = pg_temp.k_event();
set local role authenticated;
do $$ declare e uuid := pg_temp.k_event(); begin
  assert pg_temp.k_new() = '{}', 'log: a roll call by itself isn''t logged';
  assert public.mark_no_answer_left(e) = 3 and public.mark_no_answer_left(e) = 0, 'log: three never answered';
  assert pg_temp.k_new() = array['no_answers_marked_left'], 'log: marking them all is one row';
  perform public.log_export('members');
  perform public.log_export('backup');
  perform public.log_export('attendance', e);
  assert pg_temp.k_new() = array['members_exported', 'backup_exported', 'attendance_exported'], 'log: exports';
  assert pg_temp.k_err('select public.log_export(''everything'')') = '22023'
     and pg_temp.k_err('select public.log_export(''attendance'')') = '22023', 'log: only known exports';
  assert pg_temp.k_err('select * from public.owner_audit_log()') = '42501', 'log: officers can''t read it';
  assert pg_temp.k_err('select private.log_action(''members_exported'')') = '42501', 'log: nobody writes to it directly';
end $$;
reset role;
select pg_temp.k_as(4);
set local role authenticated;
do $$ begin
  perform public.set_my_presence(pg_temp.k_event(), true);
  assert pg_temp.k_new() = '{}', 'log: members marking themselves isn''t logged';
  assert pg_temp.k_err('select public.log_export(''members'')') = '42501', 'log: members can''t export';
end $$;
reset role;
select pg_temp.k_as(1);
set local role authenticated;
do $$ declare r record; begin
  perform public.owner_delete_account(pg_temp.k_user(5));
  assert pg_temp.k_new() = array['account_deleted'], 'log: a deleted account is one row';
  select * into r from public.owner_audit_log(null, null, 1);
  assert r.action = 'account_deleted' and r.actor = 'K User 1' and r.member = 'K User 5' and r.uniqname = 'kuser5' and r.event_id is null, 'log: who and whom';
  select * into r from public.owner_audit_log(pg_temp.k_event()) where action = 'no_answers_marked_left';
  assert r.actor = 'K User 2' and r.event_title = 'Code night' and r.members = array['K User 3 (kuser3)', 'K User 4 (kuser4)', 'K User 5 (kuser5)'], 'log: everyone who was marked';
  assert (select count(*) from public.owner_audit_log(pg_temp.k_event()) where action not like 'event\_%' and action not in ('checkin_opened', 'checkin_closed')) = 6, 'log: one event''s rows';
  assert not exists (select 1 from public.owner_audit_log(null, r.id) x where x.id >= r.id), 'log: older pages';
  assert (select array_agg(distinct x.action order by x.action) from public.owner_audit_log(null, null, 200, array['members_exported', 'marked_left']) x) = array['marked_left', 'members_exported'],
    'log: only the types asked for';
  assert (select count(*) from public.owner_event_audit_log(pg_temp.k_event())) = 0, 'log: the older reader still gives only removals';
end $$;
reset role;

-------------------------------------------------------------------------------
-- Club roles: director (an officer with a title) and committee (a member with one)
-------------------------------------------------------------------------------
create function pg_temp.k_role(n int) returns text language sql security definer as $$
  select concat(case when p.is_owner then 'owner' when p.is_officer then 'officer' else 'member' end, '/', p.club_title)
    from public.profiles p where p.id = pg_temp.k_user(n)
$$;
do $$ begin
  assert (select count(*) from public.profiles where club_title is not null) = 0, 'roles: nobody starts with a title';
  assert pg_temp.k_role(1) = 'owner/' and pg_temp.k_role(2) = 'officer/' and pg_temp.k_role(3) = 'member/', 'roles: as before';
  delete from public.event_presence where event_id = pg_temp.k_event();
  perform pg_temp.k_new();
end $$;

select pg_temp.k_as(1);
set local role authenticated;
do $$ declare r record; begin
  perform public.set_member_role(pg_temp.k_user(3), 'director');
  perform public.set_member_role(pg_temp.k_user(3), 'director');
  perform public.set_member_role(pg_temp.k_user(4), 'committee');
  assert pg_temp.k_role(3) = 'officer/director' and pg_temp.k_role(4) = 'member/committee', 'roles: the owner sets them';
  assert pg_temp.k_new() = array['role_changed', 'role_changed'], 'roles: one row per real change';
  select * into r from public.owner_audit_log(null, null, 1);
  assert r.actor = 'K User 1' and r.uniqname = 'kuser4' and r.role_from = 'member' and r.role_to = 'committee', 'roles: the log says from and to';
  assert pg_temp.k_err(format('select public.set_member_role(%L, %L)', pg_temp.k_user(1), 'member')) = 'P0001', 'roles: never an owner''s';
  assert pg_temp.k_err(format('select public.set_member_role(%L, %L)', pg_temp.k_user(3), 'owner')) = '22023'
     and pg_temp.k_err(format('select public.set_member_role(%L, null)', pg_temp.k_user(3))) = '22023', 'roles: only the four';
  assert pg_temp.k_err(format('select public.set_member_role(%L, %L)', pg_temp.k_user(5), 'officer')) = 'P0002', 'roles: not a deleted account''s';
  assert (select club_title from public.member_attendance where id = pg_temp.k_user(3)) = 'director', 'roles: on the member list';
end $$;
reset role;

-- A director: everything officers have, nothing of the owner's.
do $$ begin
  assert not exists (select 1 from private.raffle_eligible(pg_temp.k_event(), false, false, false) e where e.user_id = pg_temp.k_user(3)), 'roles: directors aren''t in raffles';
  assert not exists (select 1 from private.raffle_eligible(pg_temp.k_event(), false, false, false) e where e.user_id = pg_temp.k_user(4)), 'roles: nor are committee members';
  assert exists (select 1 from private.raffle_eligible(pg_temp.k_event(), true, false, false) e where e.user_id = pg_temp.k_user(4)), 'roles: unless the wheel includes them';
end $$;
select pg_temp.k_as(3);
set local role authenticated;
do $$ begin
  assert private.is_officer(), 'roles: a director is an officer';
  assert (select count(*) from public.event_codes) > 0 and (select count(*) from public.profiles) > 1, 'roles: directors see codes and members';
  perform public.log_export('members');
  assert pg_temp.k_err('select * from public.owner_audit_log()') = '42501'
     and pg_temp.k_err(format('select public.owner_delete_account(%L)', pg_temp.k_user(4))) = '42501'
     and pg_temp.k_err(format('select public.owner_remove_checkin(%L, %L, %L)', pg_temp.k_event(), pg_temp.k_user(4), 'test reason')) = '42501'
     and pg_temp.k_err(format('select public.owner_add_attendance(%L, %L)', pg_temp.k_event(), pg_temp.k_user(4))) = '42501'
     and pg_temp.k_err(format('select public.set_member_role(%L, %L)', pg_temp.k_user(4), 'officer')) = '42501', 'roles: directors have no owner powers';
  assert pg_temp.k_err('update public.profiles set club_title = null') = '42501', 'roles: directors can''t write titles';
end $$;
reset role;
-- A committee member: a member.
select pg_temp.k_as(4);
set local role authenticated;
do $$ begin
  assert not private.is_officer(), 'roles: a committee member isn''t an officer';
  assert (select count(*) from public.event_codes) = 0 and (select count(*) from public.profiles) = 1, 'roles: committee sees what members see';
  assert (select club_title from public.profiles) = 'committee', 'roles: and their own title';
  assert pg_temp.k_err(format('update public.profiles set club_title = %L', 'director')) = '42501'
     and pg_temp.k_err(format('select public.set_member_role(auth.uid(), %L)', 'officer')) = '42501'
     and pg_temp.k_err(format('select public.log_export(%L)', 'members')) = '42501', 'roles: no way up';
end $$;
reset role;
select pg_temp.k_as(2);
set local role authenticated;
do $$ begin
  assert pg_temp.k_err(format('select public.set_member_role(%L, %L)', pg_temp.k_user(3), 'member')) = '42501', 'roles: officers can''t change them';
end $$;
reset role;
do $$ begin
  assert not has_function_privilege('anon', 'public.set_member_role(uuid, text)', 'execute')
     and not has_column_privilege('anon', 'public.profiles', 'club_title', 'select')
     and not has_column_privilege('anon', 'public.member_attendance', 'club_title', 'select'), 'roles: signed out, no titles';
end $$;

-- Every way between them, the older officer switch, and a title that no longer fits.
select pg_temp.k_as(1);
set local role authenticated;
do $$ declare a text; b text; begin
  foreach a in array array['member', 'committee', 'officer', 'director'] loop
    foreach b in array array['member', 'committee', 'officer', 'director'] loop
      perform public.set_member_role(pg_temp.k_user(4), a);
      perform public.set_member_role(pg_temp.k_user(4), b);
      assert pg_temp.k_role(4) = case b when 'member' then 'member/' when 'committee' then 'member/committee' when 'officer' then 'officer/' else 'officer/director' end,
        format('roles: %s to %s', a, b);
    end loop;
  end loop;
  perform public.set_officer(pg_temp.k_user(4), false);
  assert pg_temp.k_role(4) = 'member/', 'roles: no longer an officer, no longer a director';
  perform public.set_member_role(pg_temp.k_user(4), 'committee');
  perform public.set_officer(pg_temp.k_user(4), true);
  assert pg_temp.k_role(4) = 'officer/', 'roles: made an officer, no longer committee';
  perform public.owner_delete_account(pg_temp.k_user(3));
  assert pg_temp.k_role(3) = 'member/', 'roles: deleting a director''s account clears it';
end $$;
reset role;

-- Check-in opening or closing (or the event's state changing) is sent live, empty, to officers only.
do $$ declare v_event uuid; n int; begin
  insert into public.events (title, starts_at, ends_at) values ('Live flags', now(), now() + interval '1 hour') returning id into v_event;
  delete from realtime.messages where topic = 'attendance:' || v_event;
  update public.events set title = 'Live flags!' where id = v_event;
  select count(*) into n from realtime.messages where topic = 'attendance:' || v_event and event = 'flags';
  assert n = 0, 'live flags: a new title sends nothing';
  update public.events set checkin_open = true where id = v_event;
  update public.events set state = 'cancelled' where id = v_event;
  select count(*) into n from realtime.messages where topic = 'attendance:' || v_event and event = 'flags' and private and payload - 'id' = '{}'::jsonb;
  assert n = 2, format('live flags: one private, empty message per change (got %s)', n);
  assert not has_function_privilege('authenticated', 'private.broadcast_checkin_flags()', 'execute'), 'live flags: members can''t call it';
end $$;

-- The projector: officers control it, paired screens only read what the room may see.
insert into public.events (title, starts_at, ends_at, checkin_open, capacity) values ('Projector Night', now() - interval '1 hour', now() + interval '1 hour', true, 40);
select set_config('test.pj', (select id::text from public.events where title = 'Projector Night'), true);
insert into public.attendance (event_id, user_id) select current_setting('test.pj')::uuid, pg_temp.k_user(n) from generate_series(3, 5) n;
update public.profiles set full_name = 'Pjfirst Secretlast' || right(id::text, 1), uniqname = 'pjuniq' || right(id::text, 1), deactivated_at = null
 where id in (select pg_temp.k_user(n) from generate_series(3, 5) n);
create function pg_temp.pj() returns uuid language sql as $$ select current_setting('test.pj')::uuid $$;
create function pg_temp.pj_token(n int) returns text language sql as $$ select rpad('screen' || n, 43, 'x') $$;
grant execute on function pg_temp.pj(), pg_temp.pj_token(int) to anon, authenticated;

-- Members and signed-out people: nothing. No one writes the tables directly.
select pg_temp.k_as(3);
set local role authenticated;
do $$ begin
  assert (select count(*) from public.event_projector) = 0, 'projector: members read nothing';
  assert pg_temp.k_err(format('select public.projector_view(%L)', pg_temp.pj())) = '42501'
     and pg_temp.k_err(format('select public.projector_status(%L)', pg_temp.pj())) = '42501'
     and pg_temp.k_err(format('select public.set_projector(%L, %L)', pg_temp.pj(), 'idle')) = '42501'
     and pg_temp.k_err(format('select public.set_projector_count(%L, true)', pg_temp.pj())) = '42501'
     and pg_temp.k_err(format('select public.spin_projector_wheel(%L, %L)', pg_temp.pj(), pg_temp.pj())) = '42501'
     and pg_temp.k_err(format('select public.pair_projector_screen(%L, %L)', pg_temp.pj(), 'ABCDEF')) = '42501'
     and pg_temp.k_err(format('select public.unpair_projector_screen(%L, %L)', pg_temp.pj(), pg_temp.pj())) = '42501', 'projector: members control nothing';
  assert pg_temp.k_err('select 1 from private.projector_screens') = '42501', 'projector: screens can''t be read';
end $$;
reset role;
do $$ declare f text; begin
  foreach f in array array['public.projector_view(uuid)', 'public.set_projector(uuid,text,uuid,boolean,boolean,boolean)', 'public.set_projector_count(uuid,boolean)',
    'public.spin_projector_wheel(uuid,uuid)', 'public.projector_status(uuid)', 'public.pair_projector_screen(uuid,text)', 'public.unpair_projector_screen(uuid,uuid)',
    'public.present_event_code(uuid)', 'private.projector_payload(uuid)', 'private.current_event_code(uuid)'] loop
    assert not has_function_privilege('anon', f, 'execute'), 'projector: signed out, no ' || f;
  end loop;
  assert not has_function_privilege('authenticated', 'private.projector_payload(uuid)', 'execute')
     and not has_function_privilege('authenticated', 'private.current_event_code(uuid)', 'execute'), 'projector: helpers are internal';
  assert not has_table_privilege('anon', 'public.event_projector', 'select')
     and not has_table_privilege('authenticated', 'public.event_projector', 'insert, update, delete'), 'projector: only functions write';
end $$;

-- An officer sets things up: a quiz, a question, teams, a wheel and a roll call.
select pg_temp.k_as(2);
set local role authenticated;
do $$ declare v uuid; other uuid; begin
  assert (public.projector_view(pg_temp.pj()) ->> 'view') = 'idle', 'projector: starts on the check-in screen';
  assert (public.projector_view(pg_temp.pj()) ->> 'count')::int = 3 and length(public.projector_view(pg_temp.pj()) ->> 'code') = 5, 'projector: code and count';
  assert ((public.projector_status(pg_temp.pj()) -> 'projector') ->> 'window_open')::boolean, 'projector: a window is open';
  perform public.set_projector_count(pg_temp.pj(), true);
  assert public.projector_view(pg_temp.pj()) ->> 'count' is null, 'projector: hidden count isn''t sent';
  perform public.set_projector_count(pg_temp.pj(), false);
  v := public.create_event_poll(pg_temp.pj(), 'Which year?', 'quiz', array['2004', '2006'], null, 2);
  perform set_config('test.pj_poll', v::text, true);
  perform public.open_event_poll(v);
  v := public.ask_event_question(pg_temp.pj(), 'What should we play?');
  perform set_config('test.pj_q', v::text, true);
  perform public.set_event_team_count(pg_temp.pj(), 2);
  perform public.shuffle_event_teams(pg_temp.pj());
  perform public.create_raffle_wheel(pg_temp.pj(), 'Prize');
  perform public.start_roll_call(pg_temp.pj(), 3);
  -- Only things of this event, and only real ones.
  assert pg_temp.k_err(format('select public.set_projector(%L, %L, %L)', pg_temp.pj(), 'poll', pg_temp.pj())) = 'P0002'
     and pg_temp.k_err(format('select public.set_projector(%L, %L)', pg_temp.pj(), 'poll')) = 'P0002'
     and pg_temp.k_err(format('select public.set_projector(%L, %L)', pg_temp.pj(), 'members')) = 'P0002', 'projector: no other views';
end $$;
reset role;
select set_config('test.pj_wheel', (select id::text from public.raffle_wheels where event_id = pg_temp.pj()), true);
insert into public.question_answers (question_id, sender_id, text, shown, hidden) values
  (current_setting('test.pj_q')::uuid, pg_temp.k_user(3), 'Shown answer', true, false),
  (current_setting('test.pj_q')::uuid, pg_temp.k_user(4), 'Private answer', false, false),
  (current_setting('test.pj_q')::uuid, pg_temp.k_user(5), 'Removed answer', false, true);

-- A screen nobody is signed in on: a code, then only its own event's view.
select set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true);
set local role anon;
do $$ declare v jsonb; begin
  assert (public.projector_screen_view(pg_temp.pj_token(1)) ->> 'status') = 'gone', 'screen: an unknown key gets nothing';
  assert pg_temp.k_err('select public.start_projector_screen(''short'')') = '22023', 'screen: weak keys refused';
  v := public.start_projector_screen(pg_temp.pj_token(1));
  assert v ->> 'status' = 'waiting' and v ->> 'code' ~ '^[A-Z]{6}$' and not v ? 'payload', 'screen: a code, no event';
  perform set_config('test.pj_code', v ->> 'code', true);
  v := public.start_projector_screen(pg_temp.pj_token(2));
  perform set_config('test.pj_code2', v ->> 'code', true);
end $$;
reset role;
select pg_temp.k_as(2);
set local role authenticated;
do $$ declare v uuid; begin
  assert pg_temp.k_err(format('select public.pair_projector_screen(%L, %L)', pg_temp.pj(), 'IIIIII')) = 'P0002', 'pairing: a wrong code';
  v := public.pair_projector_screen(pg_temp.pj(), lower(left(current_setting('test.pj_code'), 3)) || '-' || right(current_setting('test.pj_code'), 3));
  perform set_config('test.pj_screen', v::text, true);
  assert pg_temp.k_err(format('select public.pair_projector_screen(%L, %L)', pg_temp.pj(), current_setting('test.pj_code'))) = 'P0002', 'pairing: a code works once';
  assert jsonb_array_length(public.projector_status(pg_temp.pj()) -> 'screens') = 1, 'pairing: officers see the screen';
end $$;
reset role;

-- Quiet for 10 minutes: off the officers' list but still paired, and back once it asks again.
update private.projector_screens set seen_at = now() - interval '11 minutes' where id = current_setting('test.pj_screen')::uuid;
select pg_temp.k_as(2);
set local role authenticated;
do $$ begin
  assert jsonb_array_length(public.projector_status(pg_temp.pj()) -> 'screens') = 0, 'pairing: a quiet screen isn''t listed';
end $$;
reset role;
set local role anon;
do $$ begin
  assert public.projector_screen_view(pg_temp.pj_token(1)) ->> 'status' = 'paired', 'pairing: a quiet screen is still paired';
end $$;
reset role;
select pg_temp.k_as(2);
set local role authenticated;
do $$ begin
  assert jsonb_array_length(public.projector_status(pg_temp.pj()) -> 'screens') = 1, 'pairing: back on the list';
end $$;
reset role;

-- Ten per event: quiet ones make room, live ones don't.
do $$ declare
  v_quiet uuid[];
  i int;
begin
  for i in 1..9 loop
    insert into private.projector_screens (token_hash, event_id, paired_at, seen_at)
    values (sha256(('quiet' || i)::bytea), pg_temp.pj(), now(), now());
  end loop;
  perform pg_temp.k_as(2);
  set local role authenticated;
  assert pg_temp.k_err(format('select public.pair_projector_screen(%L, %L)', pg_temp.pj(), 'IIIIII')) = 'P0001', 'pairing: ten live screens is the limit';
  reset role;
  update private.projector_screens set seen_at = now() - interval '11 minutes' where event_id = pg_temp.pj() and id <> current_setting('test.pj_screen')::uuid;
  perform pg_temp.k_as(2);
  set local role authenticated;
  assert pg_temp.k_err(format('select public.pair_projector_screen(%L, %L)', pg_temp.pj(), 'IIIIII')) = 'P0002', 'pairing: quiet screens don''t count';
  reset role;
  delete from private.projector_screens where event_id = pg_temp.pj() and id <> current_setting('test.pj_screen')::uuid;
end $$;
update private.projector_screens set code_expires_at = now() - interval '1 second' where event_id is null;
select pg_temp.k_as(2);
set local role authenticated;
do $$ begin
  assert pg_temp.k_err(format('select public.pair_projector_screen(%L, %L)', pg_temp.pj(), current_setting('test.pj_code2'))) = 'P0002', 'pairing: an expired code';
end $$;
reset role;
do $$ begin
  assert (select count(*) from private.projector_screens where token_hash::text like '%' || pg_temp.pj_token(1) || '%') = 0
     and (select octet_length(token_hash) from private.projector_screens where id = current_setting('test.pj_screen')::uuid) = 32, 'screen: only a hash is kept';
end $$;

-- Every view, as a paired screen reads it: nothing private in any of them.
do $$
declare
  v jsonb;
  t text;
  n int;
  spec text[];
begin
  foreach spec slice 1 in array array[
    ['idle', null], ['poll', current_setting('test.pj_poll')], ['question', current_setting('test.pj_q')],
    ['raffle', current_setting('test.pj_wheel')], ['teams', null], ['roll_call', null]] loop
    for n in 0..1 loop
      perform pg_temp.k_as(2);
      set local role authenticated;
      perform public.set_projector(pg_temp.pj(), spec[1], spec[2]::uuid, n = 1);
      if spec[1] = 'raffle' and n = 1 then
        perform public.spin_projector_wheel(pg_temp.pj(), spec[2]::uuid);
        assert pg_temp.k_err(format('select public.spin_projector_wheel(%L, %L)', pg_temp.pj(), spec[2])) = 'P0001', 'raffle: two officers at once get one spin';
      end if;
      reset role;
      perform set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true);
      set local role anon;
      v := public.projector_screen_view(pg_temp.pj_token(1));
      reset role;
      t := v::text;
      assert v ->> 'status' = 'paired' and v -> 'payload' ->> 'view' = spec[1], format('screen: follows to %s (got %s)', spec[1], v -> 'payload' ->> 'view');
      assert t !~* 'secretlast|pjuniq|@|roblox\.com|Private answer|Removed answer', format('screen: %s shows nothing private', spec[1]);
      assert not exists (select 1 from public.profiles f where t like '%' || f.id || '%'), format('screen: %s has nobody''s id', spec[1]);
      if spec[1] = 'poll' then
        assert t not like '%"is_correct": true%' and (n = 1) = (jsonb_typeof(v #> '{payload,data,results}') = 'array'), 'screen: results only when on, no answer before the reveal';
        assert t not like '%"votes": 0%', 'screen: under 5 voters, no counts';
      elsif spec[1] = 'question' then
        assert (t like '%Shown answer%') = (n = 1), 'screen: answers only when on, and only shown ones';
      elsif spec[1] = 'raffle' then
        assert jsonb_typeof(v #> '{payload,data,spin}') = case n when 1 then 'object' else 'null' end, 'screen: a spin';
        assert n = 0 or v #>> '{payload,data,spin,names,0}' ~ '^Pjfirst S\.$', 'screen: names as First L.';
      elsif spec[1] = 'teams' then
        assert t like '%Pjfirst S.%', 'screen: teams as First L.';
      end if;
    end loop;
  end loop;
end $$;

-- A deleted item goes back to the check-in screen; a skipped winner leaves the screen.
select pg_temp.k_as(2);
set local role authenticated;
do $$ begin
  perform public.set_projector(pg_temp.pj(), 'question', current_setting('test.pj_q')::uuid);
  perform public.delete_event_question(current_setting('test.pj_q')::uuid);
  assert public.projector_view(pg_temp.pj()) ->> 'view' = 'idle', 'projector: deleted, back to check-in';
end $$;
reset role;

-- Changes are sent live, empty and private; a window asking isn't a change.
do $$ declare n int; begin
  delete from realtime.messages;
  update public.event_projector set window_seen_at = now() where event_id = pg_temp.pj();
  assert (select count(*) from realtime.messages) = 0, 'projector: asking sends nothing';
  update public.event_projector set view = 'teams', item_id = null where event_id = pg_temp.pj();
  select count(*) into n from realtime.messages where private and payload - 'id' = '{}'::jsonb
    and topic in ('projector:' || pg_temp.pj(), 'screen:' || current_setting('test.pj_screen'));
  assert n = 2 and (select count(*) from realtime.messages) = 2, 'projector: one empty message each';
end $$;

-- Unpaired by any officer (the owner here, not who paired it).
select pg_temp.k_as(1);
set local role authenticated;
select public.unpair_projector_screen(pg_temp.pj(), current_setting('test.pj_screen')::uuid);
reset role;
set local role anon;
do $$ declare v jsonb; begin
  assert public.projector_screen_view(pg_temp.pj_token(1)) = '{"status": "gone"}'::jsonb, 'screen: unpaired gets nothing';
  v := public.start_projector_screen(pg_temp.pj_token(3));
  perform set_config('test.pj_code', v ->> 'code', true);
end $$;
reset role;
select pg_temp.k_as(2);
set local role authenticated;
select public.pair_projector_screen(pg_temp.pj(), current_setting('test.pj_code'));
reset role;

-- The event ends: the screen stops, for good, and nothing new can be paired.
update public.events set ends_at = now() - interval '1 second' where id = pg_temp.pj();
set local role anon;
do $$ declare v jsonb; begin
  assert public.projector_screen_view(pg_temp.pj_token(3)) = '{"status": "ended"}'::jsonb, 'screen: over';
  assert public.projector_screen_view(pg_temp.pj_token(3)) = '{"status": "gone"}'::jsonb, 'screen: and unpaired';
  v := public.start_projector_screen(pg_temp.pj_token(4));
  perform set_config('test.pj_code', v ->> 'code', true);
end $$;
reset role;
select pg_temp.k_as(2);
set local role authenticated;
do $$ begin
  assert pg_temp.k_err(format('select public.pair_projector_screen(%L, %L)', pg_temp.pj(), current_setting('test.pj_code'))) = 'P0001', 'pairing: not after the event';
  assert (public.projector_view(pg_temp.pj()) ->> 'over')::boolean, 'projector: the officers'' window still works';
end $$;
reset role;

-- Activity log 2: event edits, check-in, announcements and deleted wheels are
-- recorded by the database, whoever makes the change, and filtered by person and event.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000000ac01', 'logowner@umich.edu', '{"full_name":"Lena Owner"}'),
  ('00000000-0000-0000-0000-00000000ac02', 'logofficer@umich.edu', '{"full_name":"Omar Officer"}'),
  ('00000000-0000-0000-0000-00000000ac03', 'logmember@umich.edu', '{"full_name":"Mia Member"}');
update public.profiles set is_officer = true, is_owner = id = '00000000-0000-0000-0000-00000000ac01',
       full_name = case when id = '00000000-0000-0000-0000-00000000ac01' then 'Lena Owner' else 'Omar Officer' end
 where id in ('00000000-0000-0000-0000-00000000ac01', '00000000-0000-0000-0000-00000000ac02');
create function pg_temp.al_as(n int) returns void language sql as $f$
  select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000ac0' || n,
    'email', case n when 1 then 'logowner' when 2 then 'logofficer' else 'logmember' end || '@umich.edu', 'role', 'authenticated')::text, true);
$f$;
select set_config('test.al_from', coalesce(max(id), 0)::text, true) from private.audit_log;
select pg_temp.al_as(2);
set local role authenticated;
do $$
declare v_event uuid; v_wheel uuid;
begin
  insert into public.events (title, starts_at, ends_at) values ('Log Night', now() - interval '1 hour', now() + interval '1 hour') returning id into v_event;
  perform set_config('test.al_event', v_event::text, true);
  perform public.set_checkin_open(v_event, true);
  perform public.set_checkin_open(v_event, true);  -- already open: nothing
  perform public.set_checkin_open(v_event, false);
  update public.events set title = 'Log Night 2', description = 'New words', capacity = 40 where id = v_event;
  update public.events set title = 'Log Night 2' where id = v_event;  -- the same: nothing
  perform public.set_checkin_open(v_event, true);
  update public.events set state = 'cancelled' where id = v_event;  -- closes check-in: one row
  update public.events set state = 'active' where id = v_event;
  v_wheel := public.create_raffle_wheel(v_event, 'Oops wheel');
  perform public.delete_raffle_wheel(v_wheel);
  delete from public.announcements;
  insert into public.announcements (message) values ('Pizza at 7');
  update public.announcements set id = gen_random_uuid(), message = 'Pizza at 8';
  delete from public.announcements;
  delete from public.events where id = v_event;
end $$;
reset role;
do $$
declare v_all text[]; v_edit jsonb;
begin
  select array_agg(l.action order by l.id) into v_all from private.audit_log l
   where l.id > current_setting('test.al_from')::bigint and l.actor_id = '00000000-0000-0000-0000-00000000ac02'
     and not (l.action = 'announcement_cleared' and l.details ->> 'message' <> 'Pizza at 8');
  assert v_all = array['checkin_opened', 'checkin_closed', 'event_edited', 'checkin_opened', 'event_cancelled', 'event_restored',
    'raffle_deleted', 'announcement_published', 'announcement_published', 'announcement_cleared', 'event_deleted'], 'activity 2: one row per change, in order: ' || v_all::text;
  select l.details -> 'changes' into v_edit from private.audit_log l where l.action = 'event_edited' and l.event_id = current_setting('test.al_event')::uuid;
  assert v_edit = '[{"field":"title","from":"Log Night","to":"Log Night 2"},{"field":"capacity","to":40},{"field":"description"}]'::jsonb, 'activity 2: what changed: ' || v_edit::text;
end $$;
-- An officer can't read it; the owner can, by person and by event, after the event is gone too.
set local role authenticated;
do $$ begin
  begin perform public.owner_audit_log(p_actor => '00000000-0000-0000-0000-00000000ac02'); raise exception 'FAIL activity 2: officer read it'; exception when insufficient_privilege then null; end;
  begin perform public.owner_audit_filters(); raise exception 'FAIL activity 2: officer read the filters'; exception when insufficient_privilege then null; end;
end $$;
reset role;
select pg_temp.al_as(1);
set local role authenticated;
do $$ declare v_event uuid := current_setting('test.al_event')::uuid; v jsonb;
begin
  assert (select bool_and(actor = 'Omar Officer') and count(*) >= 11 from public.owner_audit_log(p_actor => '00000000-0000-0000-0000-00000000ac02')), 'activity 2: by person';
  assert (select count(*) from public.owner_audit_log(p_event_id => v_event)) = 8, 'activity 2: by event';
  assert (select count(*) from public.owner_audit_log(p_event_id => v_event, p_actor => '00000000-0000-0000-0000-00000000ac01')) = 0, 'activity 2: both at once';
  assert (select wheel from public.owner_audit_log(p_event_id => v_event, p_actions => array['raffle_deleted'])) = 'Oops wheel', 'activity 2: which wheel';
  assert (select count(*) from public.owner_audit_log(null, null, 50, null)) > 0, 'activity 2: the call from before still works';
  v := public.owner_audit_filters();
  assert v -> 'people' @> '[{"id":"00000000-0000-0000-0000-00000000ac02","name":"Omar Officer"}]', 'activity 2: people to pick';
  assert v -> 'events' @> jsonb_build_array(jsonb_build_object('id', v_event, 'title', 'Log Night 2')), 'activity 2: a deleted event can still be picked';
end $$;
reset role;
do $$ begin
  assert not has_function_privilege('anon', 'public.owner_audit_filters()', 'execute')
     and not has_function_privilege('anon', 'public.owner_audit_log(uuid, bigint, int, text[], uuid)', 'execute'), 'activity 2: grants';
end $$;

-- Every way an event is updated or deleted, as the site does it: none fail with
-- the log on, and each leaves exactly the right rows (pg_temp.k_new(): the
-- actions since the last look, oldest first).
create function pg_temp.al_e() returns uuid language sql as $f$ select current_setting('test.al_e')::uuid $f$;
-- Moves the event in time without an officer: what that logs is thrown away.
create function pg_temp.al_move(p_start interval, p_end interval) returns void language plpgsql security definer as $f$
begin
  update public.events set starts_at = now() + p_start, ends_at = now() + p_end where id = pg_temp.al_e();
  perform pg_temp.k_new();
end $f$;
select pg_temp.al_as(2);
set local role authenticated;
do $$ declare e uuid; begin
  insert into public.events (title, starts_at, ends_at, location, category, capacity)
  values ('Paths Night', now() - interval '1 hour', now() + interval '20 minutes', 'BBB', 'meeting', 30) returning id into e;
  perform set_config('test.al_e', e::text, true);
  perform pg_temp.k_new();
end $$;

-- 1. Editing details, each field by itself, then all at once.
do $$ declare e uuid := pg_temp.al_e(); f text; v jsonb; n int; begin
  foreach f in array array[
    'title = ''Paths Night 2''', 'starts_at = starts_at - interval ''5 minutes''', 'ends_at = ends_at + interval ''5 minutes''',
    'location = ''''', 'location = ''DOW''', 'category = ''social''', 'capacity = null', 'capacity = 12', 'description = ''Hello''',
    'flyer_path = ''00000000-0000-4000-8000-000000000001.png'', flyer_width = 800, flyer_height = 800', 'flyer_path = null, flyer_width = null, flyer_height = null',
    'cover_path = ''covers/00000000-0000-4000-8000-000000000001.png'', cover_width = 1600, cover_height = 800', 'cover_path = null, cover_width = null, cover_height = null'] loop
    execute format('update public.events set %s where id = %L', f, e);
    get diagnostics n = row_count;
    assert n = 1 and pg_temp.k_new() = array['event_edited'], 'paths: one row for ' || f;
  end loop;
  update public.events set title = 'T', starts_at = starts_at - interval '1 minute', ends_at = ends_at + interval '1 minute', location = 'L',
    category = 'workshop', capacity = 9, description = 'D' where id = e;
  assert pg_temp.k_new() = array['event_edited'], 'paths: everything at once is one row';
  -- Saved with nothing changed.
  update public.events set title = 'T', location = 'L' where id = e;
  assert pg_temp.k_new() = '{}', 'paths: saving the same is nothing';
  -- The form has no seconds, so it drops the ones "Extend 30 min" left.
  update public.events set ends_at = date_trunc('minute', ends_at) + interval '7 seconds' where id = e;
  perform pg_temp.k_new();
  update public.events set ends_at = date_trunc('minute', ends_at) where id = e;
  assert pg_temp.k_new() = '{}', 'paths: dropping the seconds isn''t an edit';
end $$;

-- A new event whose first answer got lost: the site sends it again with the same
-- id, is told it exists, and updates it instead. Only a real difference counts.
do $$ declare e uuid := pg_temp.al_e(); begin
  assert pg_temp.k_err(format('insert into public.events (id, title, starts_at, ends_at) values (%L, ''T'', now(), now() + interval ''1 hour'')', e)) = '23505', 'paths: the same event twice is refused';
  update public.events set title = 'T', description = 'D' where id = e;
  assert pg_temp.k_new() = '{}', 'paths: sent twice is no edit';
end $$;

-- 2. The edit-conflict check: a save only goes through on the row it read.
do $$ declare e uuid := pg_temp.al_e(); v_read timestamptz; n int; begin
  select updated_at into v_read from public.events where id = e;
  update public.events set title = 'Stale' where id = e and updated_at = v_read - interval '1 second';
  get diagnostics n = row_count;
  assert n = 0 and pg_temp.k_new() = '{}', 'paths: a refused save logs nothing';
  update public.events set title = 'Fresh' where id = e and updated_at = v_read;
  get diagnostics n = row_count;
  assert n = 1 and pg_temp.k_new() = array['event_edited'], 'paths: the good one logs once';
end $$;

-- 3. Check-in opened and closed; reopened after the end, for its hour.
do $$ declare e uuid := pg_temp.al_e(); begin
  assert public.set_checkin_open(e, true) and pg_temp.k_new() = array['checkin_opened'], 'paths: opened';
  assert public.set_checkin_open(e, true) and pg_temp.k_new() = '{}', 'paths: two officers opening it is one';
  assert not public.set_checkin_open(e, false) and pg_temp.k_new() = array['checkin_closed'], 'paths: closed';
  assert not public.set_checkin_open(e, false) and pg_temp.k_new() = '{}', 'paths: closing it twice is one';
  perform pg_temp.al_move(interval '-2 hours', interval '-10 minutes');
  assert public.set_checkin_open(e, true) and pg_temp.k_new() = array['checkin_opened'], 'paths: reopened after the end';
  assert not public.set_checkin_open(e, false) and pg_temp.k_new() = array['checkin_closed'], 'paths: and closed again';
  perform public.set_checkin_open(e, true);
end $$;
reset role;
-- Its hour ran out: closed by the clock (nothing is written). Opening it again counts.
update public.events set checkin_reopened_until = now() - interval '1 minute' where id = pg_temp.al_e();
select pg_temp.k_new();
set local role authenticated;
do $$ declare e uuid := pg_temp.al_e(); begin
  assert public.set_checkin_open(e, true) and pg_temp.k_new() = array['checkin_opened'], 'paths: reopened after its hour ran out';
end $$;

-- 4. Extend 30 min: the site's own update, before and after the end.
do $$
declare e uuid := pg_temp.al_e(); v_end timestamptz; n int;
begin
  -- Reopened after the end and still open: only the time changes.
  select ends_at into v_end from public.events where id = e;
  update public.events set ends_at = now() + interval '30 minutes', checkin_reopened = false, checkin_reopened_until = null
   where id = e and ends_at = v_end and state = 'active';
  get diagnostics n = row_count;
  assert n = 1 and pg_temp.k_new() = array['event_edited'], 'paths: extended while reopened';
  assert public.checkin_is_open(x) from public.events x where x.id = e;
  -- A second tap, with the end it saw before.
  update public.events set ends_at = now() + interval '60 minutes', checkin_reopened = false, checkin_reopened_until = null
   where id = e and ends_at = v_end and state = 'active';
  get diagnostics n = row_count;
  assert n = 0 and pg_temp.k_new() = '{}', 'paths: a second tap changes and logs nothing';
  -- Before the end, check-in open.
  update public.events set ends_at = ends_at + interval '30 minutes', checkin_reopened = false, checkin_reopened_until = null where id = e;
  assert pg_temp.k_new() = array['event_edited'], 'paths: extended before the end';
  -- After the end, with check-in left open: people can check in again, so both.
  perform pg_temp.al_move(interval '-2 hours', interval '-10 minutes');
  update public.events set ends_at = now() + interval '30 minutes', checkin_reopened = false, checkin_reopened_until = null where id = e;
  assert pg_temp.k_new() = array['checkin_opened', 'event_edited'], 'paths: extended after the end opens check-in again';
  -- Closed by an officer: extending doesn't open it.
  perform public.set_checkin_open(e, false);
  perform pg_temp.al_move(interval '-2 hours', interval '-10 minutes');
  update public.events set ends_at = now() + interval '30 minutes', checkin_reopened = false, checkin_reopened_until = null where id = e;
  assert pg_temp.k_new() = array['event_edited'], 'paths: extended with check-in closed';
end $$;

-- 5. Cancel, archive and restore, with check-in open and closed; every order.
do $$ declare e uuid := pg_temp.al_e(); begin
  perform public.set_checkin_open(e, true);
  perform pg_temp.k_new();
  update public.events set state = 'cancelled' where id = e;
  assert pg_temp.k_new() = array['event_cancelled'], 'paths: cancelled with check-in open is one row';
  assert not (select checkin_open from public.events where id = e), 'paths: and check-in is closed';
  assert not public.set_checkin_open(e, true) and pg_temp.k_new() = '{}', 'paths: check-in stays closed on a cancelled event';
  update public.events set state = 'archived' where id = e;
  assert pg_temp.k_new() = array['event_archived'], 'paths: archived';
  update public.events set title = 'Edited while archived' where id = e;
  assert pg_temp.k_new() = array['event_edited'], 'paths: edited while archived';
  update public.events set state = 'active' where id = e;
  assert pg_temp.k_new() = array['event_restored'], 'paths: restored from the archive';
  update public.events set state = 'active' where id = e;
  assert pg_temp.k_new() = '{}', 'paths: restored twice is one';
  update public.events set state = 'cancelled' where id = e;
  update public.events set state = 'active' where id = e;
  assert pg_temp.k_new() = array['event_cancelled', 'event_restored'], 'paths: cancelled and restored';
end $$;
reset role;

-- 6. A busy event writes no event rows: nothing a member, a projector or a
-- phone does updates the event, however often it's asked.
select pg_temp.al_as(2);
set local role authenticated;
do $$ declare e uuid := pg_temp.al_e(); begin
  perform public.set_checkin_open(e, true);
  perform pg_temp.k_new();
  perform public.create_raffle_wheel(e, 'Busy wheel');
  perform public.set_event_team_count(e, 2);
  perform public.ask_event_question(e, 'Busy?');
  perform set_config('test.al_poll', public.create_event_poll(e, 'Busy?', 'single', array['Yes', 'No'], null, null)::text, true);
  perform public.open_event_poll(current_setting('test.al_poll')::uuid);
end $$;
reset role;
select set_config('test.al_code', (select c.code from private.current_event_code(pg_temp.al_e()) c), true);
select set_config('test.al_before', (select x.updated_at::text from public.events x where x.id = pg_temp.al_e()), true);
select pg_temp.al_as(3);
set local role authenticated;
do $$ declare e uuid := pg_temp.al_e(); begin
  assert public.check_in(current_setting('test.al_code')) ->> 'status' = 'ok', 'paths: a member checks in';
  for i in 1..5 loop
    perform public.check_in(current_setting('test.al_code'));
    perform public.my_event_presence();
    perform public.my_open_polls();
    perform public.my_raffle_wins();
    perform public.set_my_presence(e, i % 2 = 1);
  end loop;
end $$;
reset role;
select pg_temp.al_as(2);
set local role authenticated;
do $$ declare e uuid := pg_temp.al_e(); w uuid; begin
  select id into w from public.raffle_wheels where event_id = e;
  perform public.set_projector(e, 'raffle', w);
  for i in 1..20 loop
    perform public.projector_view(e);
    perform public.projector_status(e);
    perform public.event_presence_overview(e);
  end loop;
  perform public.start_roll_call(e);
  perform public.end_roll_call(e);
  perform public.regenerate_event_code(e);
  perform public.close_event_poll(current_setting('test.al_poll')::uuid);
  assert pg_temp.k_new() = '{}', 'paths: a busy event logs nothing by itself';
end $$;
reset role;
do $$ begin
  -- However it's done, only set_checkin_open() (one tap by an officer) updates events from inside the database.
  assert (select array_agg(p.oid::regprocedure::text order by 1) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname in ('public', 'private') and p.prosrc ~* 'update\s+(only\s+)?(public\.)?events\M')
       = array['set_checkin_open(uuid,boolean)'], 'paths: a new function updates events: make sure it can''t flood the activity log';
end $$;

-- 7. Deleting: refused with attendance (and logs nothing); without any, the row
-- outlives the event and everything on it.
set local role authenticated;
do $$ declare e uuid := pg_temp.al_e(); v uuid; w uuid; begin
  assert pg_temp.k_err(format('delete from public.events where id = %L', e)) = 'P0001', 'paths: an event with attendance can''t be deleted';
  assert exists (select 1 from public.events where id = e) and pg_temp.k_new() = '{}', 'paths: a refused delete logs nothing';

  insert into public.events (title, starts_at, ends_at) values ('Mistake', now() - interval '1 hour', now() + interval '1 hour') returning id into v;
  perform set_config('test.al_gone', v::text, true);
  w := public.create_raffle_wheel(v, 'Goes too');
  perform public.set_event_team_count(v, 2);
  perform public.ask_event_question(v, 'Goes too?');
  perform public.create_event_poll(v, 'Goes too?', 'single', array['Yes', 'No'], null, null);
  perform public.set_projector(v, 'raffle', w);
  perform public.set_checkin_open(v, true);
  assert pg_temp.k_new() = array['checkin_opened'], 'paths: ready to delete';
  delete from public.events where id = v;
  assert pg_temp.k_new() = array['event_deleted'], 'paths: deleted is one row, whatever was on it';
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from public.events where id = current_setting('test.al_gone')::uuid)
     and (select details ->> 'event' = 'Mistake' and details ->> 'actor' = 'Omar Officer' and details ? 'event_starts_at'
            from private.audit_log where action = 'event_deleted' and event_id = current_setting('test.al_gone')::uuid), 'paths: the log still says which event, and who';
end $$;
select pg_temp.al_as(1);
set local role authenticated;
do $$ begin
  assert (select array_agg(l.action order by l.id) from public.owner_audit_log(p_event_id => current_setting('test.al_gone')::uuid) l) = array['checkin_opened', 'event_deleted'], 'paths: the owner can still read a deleted event''s log';
end $$;
reset role;

-- 8. The only automatic update: the creator's account row goes, so created_by empties.
insert into auth.users (id, email, raw_user_meta_data) values ('00000000-0000-0000-0000-00000000ac04', 'logcreator@umich.edu', '{"full_name":"Cory Creator"}');
do $$ declare e uuid; begin
  insert into public.events (title, starts_at, ends_at, created_by) values ('Orphan', now(), now() + interval '1 hour', '00000000-0000-0000-0000-00000000ac04') returning id into e;
  perform pg_temp.k_new();
  delete from auth.users where id = '00000000-0000-0000-0000-00000000ac04';
  assert (select created_by is null from public.events where id = e) and pg_temp.k_new() = '{}', 'paths: that works, and isn''t an edit';
end $$;

-- 9. Someone who isn't an officer changes nothing, so nothing is logged.
select pg_temp.al_as(3);
set local role authenticated;
do $$ declare n int; begin
  update public.events set title = 'Hacked' where id = pg_temp.al_e();
  get diagnostics n = row_count;
  assert n = 0, 'paths: members can''t edit events';
  delete from public.events where id = pg_temp.al_e();
  get diagnostics n = row_count;
  assert n = 0 and pg_temp.k_new() = '{}', 'paths: or delete them';
end $$;
reset role;

-- ===== Error alerts =====
do $$ begin
  assert not has_table_privilege('anon', 'private.site_errors', 'select, insert, update, delete')
     and not has_table_privilege('authenticated', 'private.site_errors', 'select, insert, update, delete')
     and not has_table_privilege('service_role', 'private.site_errors', 'select, insert, update, delete'), 'errors: no API role touches the table';
  assert not has_function_privilege('anon', 'public.record_site_error(text, text, text)', 'execute')
     and not has_function_privilege('authenticated', 'public.record_site_error(text, text, text)', 'execute')
     and not has_function_privilege('anon', 'public.clear_old_site_errors()', 'execute')
     and not has_function_privilege('authenticated', 'public.clear_old_site_errors()', 'execute')
     and has_function_privilege('service_role', 'public.record_site_error(text, text, text)', 'execute')
     and has_function_privilege('service_role', 'public.clear_old_site_errors()', 'execute'), 'errors: the server only';
end $$;

set local role service_role;
do $$ declare r record; begin
  select * into r from public.record_site_error('server', 'Row 12 of ann@umich.edu, 11111111-2222-3333-4444-555555555555 broke', '/events/11111111-2222-3333-4444-555555555555?code=SECRET#x');
  assert r.send_email and r.is_new and r.times_since_email = 1 and not r.last_today, 'errors: a new one is emailed';
  assert r.message = 'Row 12 of [email], [id] broke' and r.page = '/events/[id]', 'errors: emails, ids and what follows ? are taken out: ' || r.message || ' ' || r.page;
  select * into r from public.record_site_error('server', 'Row 13 of bob@umich.edu, 11111111-2222-3333-4444-666666666666 broke', '/events/11111111-2222-3333-4444-666666666666');
  assert not r.send_email and not r.is_new and r.times_since_email = 1, 'errors: the same one again isn''t';
  select * into r from public.record_site_error('server', null, null);
  assert r.send_email and r.message = 'No message' and r.page = '', 'errors: nothing to say still counts';
  select * into r from public.record_site_error('server', repeat('x', 9000), '/' || repeat('y', 9000));
  assert char_length(r.message) = 500 and char_length(r.page) = 200, 'errors: long ones are cut';
  begin
    perform public.record_site_error('other', 'x', '/');
    assert false, 'errors: unknown source accepted';
  exception when invalid_parameter_value then null; end;
end $$;
reset role;

-- An hour later: one more email, counting what was missed.
update private.site_errors set emailed_at = emailed_at - interval '61 minutes' where message like 'Row 13%';
do $$ declare r record; begin
  select * into r from public.record_site_error('server', 'Row 14 of c@umich.edu, 11111111-2222-3333-4444-555555555555 broke', '/events/11111111-2222-3333-4444-555555555555');
  assert r.send_email and not r.is_new and r.times_since_email = 2, 'errors: after an hour, one more';
end $$;

-- The day's limits: 10 for browsers, 30 in all; a day later they start again.
delete from private.site_errors;
do $$ declare r record; n int := 0; begin
  for i in 1..12 loop
    select * into r from public.record_site_error('browser', 'b' || chr(96 + i), '/');
    n := n + r.send_email::int;
    assert r.last_today = (i = 10), 'errors: the browser''s last email says so';
  end loop;
  assert n = 10, 'errors: 10 a day from browsers';
  for i in 1..25 loop
    select * into r from public.record_site_error('server', 's' || chr(96 + i), '/');
    n := n + r.send_email::int;
    assert r.last_today = (i = 20), 'errors: the last email of all says so';
  end loop;
  assert n = 30, 'errors: 30 a day in all';
  update private.site_errors set emailed_at = emailed_at - interval '1 day';
  select * into r from public.record_site_error('server', 'sy', '/');
  assert r.send_email and r.is_new, 'errors: one that was held back is emailed the next day';
end $$;

-- Made-up reports can't fill the table, or crowd out the server's.
delete from private.site_errors;
do $$ declare r record; begin
  for i in 1..20 loop
    perform public.record_site_error('browser', 'junk ' || chr(96 + i), '/');
  end loop;
  assert (select count(*) from private.site_errors) = 16
     and (select times from private.site_errors where key = 'more-browser') = 5, 'errors: 15 new kinds a day from browsers, then one shared row';
  perform public.record_site_error('browser', 'junk a', '/');
  assert (select times from private.site_errors where message = 'junk a') = 2, 'errors: a known one still counts as itself';
  -- 40 days of it, with every one kept busy: never near 500.
  for d in 1..40 loop
    update private.site_errors set first_seen_at = first_seen_at - interval '1 day', emailed_at = emailed_at - interval '1 day' where source = 'browser';
    perform public.clear_old_site_errors();
    for i in 1..20 loop
      perform public.record_site_error('browser', translate(d::text, '0123456789', 'abcdefghij') || ' junk ' || chr(96 + i), '/');
    end loop;
  end loop;
  assert (select count(*) from private.site_errors) between 400 and 480, 'errors: junk every day never fills the 500 places';
  select * into r from public.record_site_error('server', 'real', '/');
  assert r.send_email, 'errors: a real one still gets its email';
  for i in 1..510 loop
    perform public.record_site_error('server', translate(i::text, '0123456789', 'abcdefghij'), '/');
  end loop;
  assert (select count(*) from private.site_errors where source = 'server') = 501
     and (select times from private.site_errors where key = 'more-server') = 11, 'errors: 500 kinds from the server, then one shared row';
end $$;

-- What the daily job deletes.
delete from private.site_errors;
insert into private.site_errors (key, source, message, page, first_seen_at, last_seen_at, emailed_at) values
  ('t1', 'server', 'old', '/', now() - interval '60 days', now() - interval '31 days', now() - interval '31 days'),
  ('t2', 'server', 'still happening', '/', now() - interval '60 days', now(), null),
  ('t3', 'browser', 'first long ago', '/', now() - interval '31 days', now(), now() - interval '2 days'),
  ('t4', 'browser', 'emailed today', '/', now() - interval '31 days', now(), now()),
  ('t5', 'browser', 'recent', '/', now() - interval '29 days', now(), null);
insert into private.browser_report_counts (hour, sender) values (date_trunc('hour', now()) - interval '1 hour', 'old'), (date_trunc('hour', now()), 'new');
do $$ begin
  assert public.clear_old_site_errors() = 2, 'errors: the old ones go';
  assert (select array_agg(key order by key) from private.site_errors) = array['t2', 't4', 't5'], 'errors: the others stay';
  assert (select array_agg(sender) from private.browser_report_counts) = array['new'], 'errors: finished hours'' counts go';
end $$;

-- Browser reports: 5 an hour from one address, 60 in all. A refused one stores nothing.
delete from private.site_errors; delete from private.browser_report_counts;
do $$ begin
  assert not has_table_privilege('service_role', 'private.browser_report_counts', 'select, insert, update, delete')
     and not has_table_privilege('authenticated', 'private.browser_report_counts', 'select, insert, update, delete')
     and not has_table_privilege('anon', 'private.browser_report_counts', 'select, insert, update, delete')
     and not has_function_privilege('anon', 'public.record_browser_error(text, text, text)', 'execute')
     and not has_function_privilege('authenticated', 'public.record_browser_error(text, text, text)', 'execute')
     and has_function_privilege('service_role', 'public.record_browser_error(text, text, text)', 'execute'), 'browser reports: the server only';
end $$;
set local role service_role;
do $$ declare n int := 0; begin
  for i in 1..8 loop
    n := n + (select count(*) from public.record_browser_error('one', 'same', '/'));
  end loop;
  assert n = 5, 'browser reports: 5 an hour from one address';
  for i in 1..70 loop
    n := n + (select count(*) from public.record_browser_error('other ' || i, 'same', '/'));
  end loop;
  assert n = 60, 'browser reports: 60 an hour in all';
  begin
    perform public.record_browser_error('', 'x', '/');
    assert false, 'browser reports: no sender accepted';
  exception when invalid_parameter_value then null; end;
end $$;
reset role;
do $$ declare n int; begin
  assert (select times from private.site_errors) = 60, 'browser reports: refused ones aren''t stored';
  assert (select count(*) from private.browser_report_counts) = 56, 'browser reports: nor counted';
  update private.browser_report_counts set hour = hour - interval '1 hour';
  select count(*) into n from public.record_browser_error('one', 'same', '/');
  assert n = 1 and (select count(*) from private.browser_report_counts) = 1, 'browser reports: a new hour starts again';
end $$;

-------------------------------------------------------------------------------
-- Where sign-ups come from: one count per new member, no names, officers only.
--   951-956 new members, 957 an officer
-------------------------------------------------------------------------------
insert into auth.users (id, email)
select ('00000000-0000-0000-0000-000000000' || n)::uuid, 'join' || n || '@umich.edu' from generate_series(951, 957) n;
update public.profiles set is_officer = true where uniqname = 'join957';
delete from private.join_sources;

create function pg_temp.act_as(p_n int, p_email text default null) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', '00000000-0000-0000-0000-000000000' || p_n, 'role', 'authenticated',
    'email', coalesce(p_email, 'join' || p_n || '@umich.edu'))::text, true);
$$;
do $$ begin
  assert not has_table_privilege('authenticated', 'private.join_sources', 'select, insert, update, delete')
     and not has_table_privilege('anon', 'private.join_sources', 'select, insert, update, delete')
     and not has_table_privilege('service_role', 'private.join_sources', 'select, insert, update, delete')
     and not has_function_privilege('anon', 'public.finish_sign_up(text)', 'execute')
     and not has_function_privilege('anon', 'public.join_source_counts(timestamptz, timestamptz)', 'execute')
     and has_function_privilege('authenticated', 'public.finish_sign_up(text)', 'execute'), 'join sources: who can do what';
  assert (select array_agg(column_name::text order by ordinal_position) from information_schema.columns
           where table_schema = 'private' and table_name = 'join_sources') = array['week', 'label', 'joined'], 'join sources: nothing about who';
end $$;

select pg_temp.act_as(951);
set local role authenticated;
select public.finish_sign_up('  Diag Board!! '); -- tidied like the QR code page does
select public.finish_sign_up('again');            -- already signed up: nothing
update public.profiles set onboarded_at = null where uniqname = 'join951'; -- can't be undone
select public.finish_sign_up('again');
select pg_temp.act_as(952);
select public.finish_sign_up('diag-board');
select pg_temp.act_as(953);
select public.finish_sign_up(null);
select pg_temp.act_as(954);
select public.finish_sign_up('💥 !!');            -- nothing left of it
select pg_temp.act_as(955);
update public.profiles set onboarded_at = now() where uniqname = 'join955'; -- how the site did it before
select pg_temp.act_as(956);
select public.finish_sign_up(repeat('a', 47) || '-' || repeat('b', 5000));
do $$ begin
  begin perform public.join_source_counts(null, null); assert false, 'join sources: a member read them';
  exception when insufficient_privilege then null; end;
  perform pg_temp.act_as(956, 'someone@gmail.com');
  begin perform public.finish_sign_up('x'); assert false, 'join sources: not umich';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ declare v_week date := date_trunc('week', now() at time zone 'America/Detroit')::date; begin
  assert (select count(*) from public.profiles where uniqname like 'join95_' and onboarded_at is not null) = 6, 'join sources: all six are signed up';
  assert (select jsonb_object_agg(label, joined) from private.join_sources where week = v_week)
       = jsonb_build_object('diag-board', 2, 'unknown', 3, repeat('a', 47), 1), 'join sources: counts ' || (select jsonb_object_agg(label, joined)::text from private.join_sources);
end $$;

-- Officers' numbers: whole weeks, the most first.
insert into private.join_sources values ('2026-09-07', 'festival', 9), ('2026-09-14', 'festival', 1), ('2026-09-14', 'poster', 4);
select pg_temp.act_as(957);
set local role authenticated;
do $$ declare r jsonb; begin
  r := public.join_source_counts('2026-09-16 12:00-04', '2026-09-21 00:00-04'); -- from midweek; ends as the next week starts
  assert r = '{"since": "2026-09-07", "sources": [{"label": "poster", "joined": 4}], "other": 1}', 'join sources: a label with fewer than 3 in the range isn''t named ' || r::text;
  r := public.join_source_counts(null, null);
  assert r -> 'sources' = jsonb_build_array(jsonb_build_object('label', 'festival', 'joined', 10), jsonb_build_object('label', 'poster', 'joined', 4),
      jsonb_build_object('label', 'unknown', 'joined', 3)) and r -> 'other' = '3', 'join sources: all time ' || r::text;
  r := public.join_source_counts('2026-01-01', '2026-02-01');
  assert r -> 'sources' = '[]' and r -> 'other' = '0', 'join sources: none';
end $$;
reset role;

-------------------------------------------------------------------------------
-- Reminders for people who RSVP'd: when they're due, sent once, server only.
-------------------------------------------------------------------------------
do $$ begin
  assert not has_table_privilege('authenticated', 'public.rsvp_reminders_sent', 'select, insert, update, delete')
     and not has_table_privilege('anon', 'public.rsvp_reminders_sent', 'select, insert, update, delete')
     and not has_table_privilege('service_role', 'private.reminder_settings', 'select, insert, update, delete')
     and not has_table_privilege('service_role', 'private.reminder_calls', 'select, insert, update, delete')
     and not has_function_privilege('anon', 'public.claim_rsvp_reminders(uuid)', 'execute')
     and not has_function_privilege('authenticated', 'public.claim_rsvp_reminders(uuid)', 'execute')
     and has_function_privilege('service_role', 'public.claim_rsvp_reminders(uuid)', 'execute'), 'rsvp reminders: the server only';
  assert (select count(*) from cron.job where command like '%rsvp_reminders%' and schedule = '*/5 * * * *') = 1, 'rsvp reminders: scheduled';
end $$;
delete from public.event_reminders_sent;
update public.events set state = 'archived';
insert into public.events (id, title, starts_at, ends_at)
select ('00000000-0000-0000-0000-000000000' || n)::uuid, 'Remind ' || n, now() + i::interval, now() + i::interval + interval '2 hours'
  from (values (971, '24 hours'), (972, '24 hours 1 minute'), (973, '20 hours'), (974, '60 minutes'), (975, '61 minutes'), (976, '15 minutes'), (977, '23 hours')) v (n, i);
update public.events set state = 'cancelled' where title = 'Remind 977';
-- The daily reminder went out for this one. People who RSVP'd don't get that, so they still get theirs.
insert into public.event_reminders_sent (event_id) values ('00000000-0000-0000-0000-000000000974');

create function pg_temp.due() returns text language sql as $$
  select string_agg(right(event_id::text, 3) || ' ' || kind, ', ' order by event_id, kind) from private.due_rsvp_reminders()
$$;
-- Calls the site as the schedule does, and answers as the site does.
create function pg_temp.run() returns jsonb language plpgsql as $$
declare v_calls int := (select count(*) from net.calls); v jsonb; begin
  perform private.call_for_rsvp_reminders();
  if (select count(*) from net.calls) = v_calls then return '"no call"'; end if;
  select public.claim_rsvp_reminders(split_part(headers ->> 'Authorization', ' ', 2)::uuid) into v from net.calls order by id desc limit 1;
  return (select coalesce(jsonb_agg(right(x ->> 'event_id', 3) || ' ' || (x ->> 'kind') order by x ->> 'event_id'), '[]') from jsonb_array_elements(v) x);
end $$;

do $$ declare v_code uuid; begin
  assert pg_temp.due() = '971 day, 974 hour', 'rsvp reminders: due ' || pg_temp.due();
  assert pg_temp.run() = '"no call"', 'rsvp reminders: nobody is called without an address';
  begin
    update private.reminder_settings set site_url = 'http://example.com';
    assert false, 'rsvp reminders: https only';
  exception when check_violation then null; end;
  update private.reminder_settings set site_url = 'https://club.example';

  -- A wrong, old or used code gets nothing, and uses up nothing.
  assert public.claim_rsvp_reminders(gen_random_uuid()) is null and public.claim_rsvp_reminders(null) is null, 'rsvp reminders: wrong code';
  insert into private.reminder_calls (created_at) values (now() - interval '11 minutes') returning code into v_code;
  assert public.claim_rsvp_reminders(v_code) is null, 'rsvp reminders: old code';
  assert pg_temp.due() = '971 day, 974 hour', 'rsvp reminders: still due';

  assert pg_temp.run() = '["971 day", "974 hour"]', 'rsvp reminders: sent';
  assert (select url from net.calls order by id desc limit 1) = 'https://club.example/api/cron/rsvp-reminders', 'rsvp reminders: the address';
  assert public.claim_rsvp_reminders((select split_part(headers ->> 'Authorization', ' ', 2)::uuid from net.calls order by id desc limit 1)) is null, 'rsvp reminders: a code works once';
  assert pg_temp.run() = '"no call"', 'rsvp reminders: once each';

  -- Moved by two hours: not again. Moved to another day: again.
  update public.events set starts_at = now() + interval '22 hours', ends_at = now() + interval '25 hours' where title = 'Remind 971';
  assert pg_temp.run() = '"no call"', 'rsvp reminders: moved a little';
  update public.rsvp_reminders_sent set starts_at = starts_at - interval '3 days' where event_id = '00000000-0000-0000-0000-000000000971';
  assert pg_temp.run() = '["971 day"]', 'rsvp reminders: moved to another day';
  assert (select count(*) from public.rsvp_reminders_sent where event_id = '00000000-0000-0000-0000-000000000971') = 1, 'rsvp reminders: one row each';
end $$;

-------------------------------------------------------------------------------
-- Get involved: members see and change only their own answer, officers read all.
--   981, 982 members, 983 an officer, 984 a member with no answer
-------------------------------------------------------------------------------
insert into auth.users (id, email)
select ('00000000-0000-0000-0000-000000000' || n)::uuid, 'join' || n || '@umich.edu' from generate_series(981, 984) n;
update public.profiles set is_officer = true where uniqname = 'join983';
create function pg_temp.role_id(p text) returns uuid language sql security definer as $$ select id from public.involved_roles where name = p $$;
do $$ begin
  assert (select not is_open from public.involved_form) and not exists (select 1 from public.involved_roles), 'involved: starts closed and empty';
  assert (select count(*) from cron.job where command like '%involved_answers%interval ''1 year''%') = 1, 'involved: old answers deleted';
end $$;

-- Signed out: the list and whether it's open, nothing else.
set local role anon;
do $$ declare q text; begin
  perform * from public.involved_roles; perform * from public.involved_form;
  foreach q in array array['select * from public.involved_answers', 'select * from public.involved_picks', 'update public.involved_form set is_open = true',
      'select public.save_involved_answer(null, null)', 'select public.save_involved_roles(null, ''[]'')'] loop
    begin execute q; assert false, 'involved: signed out can ' || q;
    exception when insufficient_privilege then null; end;
  end loop;
end $$;
set local role authenticated;

-- A member can't change the list, the form or write straight to the tables.
select pg_temp.act_as(981);
do $$ declare q text; n int; begin
  foreach q in array array['select public.save_involved_roles(null, ''[]'')', 'insert into public.involved_roles (position, name) values (0, ''x'')',
      'update public.involved_roles set name = ''x''', 'delete from public.involved_roles', 'update public.involved_answers set why = ''x''',
      'insert into public.involved_answers (user_id) values (auth.uid())', 'insert into public.involved_picks values (auth.uid(), gen_random_uuid())'] loop
    begin execute q; assert false, 'involved: member can ' || q;
    exception when insufficient_privilege then null; end;
  end loop;
  update public.involved_form set is_open = true; get diagnostics n = row_count;
  assert n = 0, 'involved: a member can''t open the form';
end $$;

-- An officer fills in the list and opens the form.
select pg_temp.act_as(983);
do $$ declare v_at timestamptz; bad text; begin
  v_at := public.save_involved_roles(null, '[{"name":"Aa","blurb":"First"},{"name":"Bb"},{"name":"Cc"}]');
  assert v_at is not null, 'involved: saved';
  begin
    perform public.save_involved_roles(null, '[]');
    assert false, 'involved: an older copy overwrote a newer one';
  exception when serialization_failure then null; end;
  foreach bad in array array['{}', '[{"name":"Aa"},{"name":"aa"}]', '[{"id":"00000000-0000-0000-0000-000000000001","name":"Zz"}]'] loop
    begin perform public.save_involved_roles(v_at, bad::jsonb); assert false, 'involved: accepted ' || bad;
    exception when invalid_parameter_value then null; end;
  end loop;
  begin perform public.save_involved_roles(v_at, '[{"name":"<b>x"}]'); assert false, 'involved: tags accepted';
  exception when check_violation then null; end;
end $$;

select pg_temp.act_as(981);
do $$ begin
  perform public.save_involved_answer(array[pg_temp.role_id('Aa')], 'x');
  assert false, 'involved: answered while closed';
exception when raise_exception then assert sqlerrm = 'form_closed', sqlerrm; end $$;
select pg_temp.act_as(983);
update public.involved_form set is_open = true;
update public.involved_form set is_open = true;  -- already open: nothing logged

select pg_temp.act_as(981);
select public.save_involved_answer(array[pg_temp.role_id('Aa'), pg_temp.role_id('Aa'), pg_temp.role_id('Bb')], E' I like\r\nevents \n');
do $$ begin
  assert (select why from public.involved_answers) = E'I like\nevents' and (select count(*) from public.involved_picks) = 2, 'involved: answer saved';
  begin perform public.save_involved_answer('{}', 'x'); assert false, 'involved: nothing picked';
  exception when invalid_parameter_value then null; end;
  begin perform public.save_involved_answer(array[gen_random_uuid()], 'x'); assert false, 'involved: unknown pick';
  exception when raise_exception then assert sqlerrm = 'roles_changed', sqlerrm; end;
  begin perform public.save_involved_answer(array[pg_temp.role_id('Aa')], repeat('x', 501)); assert false, 'involved: too long';
  exception when check_violation then null; end;
  assert (select count(*) from public.involved_picks) = 2, 'involved: a refused change keeps the old answer';
end $$;
select pg_temp.act_as(982);
select public.save_involved_answer(array[pg_temp.role_id('Bb')], null);
do $$ begin
  assert (select count(*) from public.involved_answers) = 1 and (select count(*) from public.involved_picks) = 1, 'involved: only your own';
end $$;
delete from public.involved_answers;
do $$ begin assert not exists (select 1 from public.involved_answers), 'involved: withdrawn'; end $$;
select pg_temp.act_as(981, 'someone@gmail.com');
do $$ begin perform public.save_involved_answer(array[pg_temp.role_id('Aa')], 'x'); assert false, 'involved: umich only';
exception when insufficient_privilege then null; end $$;

-- The officer sees what's left. Renamed: the pick follows. Taken off: hidden if picked, deleted if not.
select pg_temp.act_as(983);
do $$ declare v_aa uuid := pg_temp.role_id('Aa'); begin
  assert (select array_agg(user_id::text) from public.involved_answers) = array['00000000-0000-0000-0000-000000000981'], 'involved: officers read all, withdrawing took only their own';
  perform public.save_involved_roles((select updated_at from public.site_content_edits where section = 'involved'), jsonb_build_array(jsonb_build_object('id', v_aa, 'name', 'Aaa')));
  assert (select string_agg(name || removed, ' ' order by name) from public.involved_roles) = 'Aaafalse Bbtrue', 'involved: renamed, hidden, deleted';
end $$;
select pg_temp.act_as(984);
do $$ begin
  assert (select array_agg(name) from public.involved_roles) = array['Aaa'], 'involved: members see the current list';
  perform public.save_involved_answer(array[pg_temp.role_id('Bb')], null);
  assert false, 'involved: picked one taken off';
exception when raise_exception then assert sqlerrm = 'roles_changed', sqlerrm; end $$;
reset role;
select set_config('request.jwt.claims', '', true);
update public.profiles set deactivated_at = now() where uniqname = 'join981';
update public.involved_form set is_open = false;
do $$ begin
  assert (select array_agg(action || coalesce(right(actor_id::text, 3), '') order by id) from private.audit_log where action like 'involved%')
    = array['involved_opened983', 'involved_closed'], 'involved: opening and closing is logged, with who';
end $$;
do $$ begin assert not exists (select 1 from public.involved_answers) and not exists (select 1 from public.involved_picks), 'involved: deleted with the account'; end $$;

-------------------------------------------------------------------------------
-- Festival mode: officers run tabling sessions; sign-ups with the label count.
--   971-978 sign up (971 also a member with no rights), 979 an officer
-------------------------------------------------------------------------------
insert into auth.users (id, email)
select ('00000000-0000-0000-0000-000000000' || n)::uuid, 'join' || n || '@umich.edu' from generate_series(971, 979) n;
update public.profiles set is_officer = true where uniqname = 'join979';
delete from private.join_sources;
do $$ begin
  assert not has_table_privilege('authenticated', 'private.tabling_sessions', 'select, insert, update, delete')
     and not has_table_privilege('anon', 'private.tabling_sessions', 'select, insert, update, delete')
     and not has_table_privilege('service_role', 'private.tabling_sessions', 'select, insert, update, delete')
     and not has_function_privilege('anon', 'public.start_tabling(text)', 'execute')
     and not has_function_privilege('anon', 'public.end_tabling(uuid)', 'execute')
     and not has_function_privilege('anon', 'public.tabling_sessions()', 'execute'), 'tabling: who can do what';
  assert (select array_agg(column_name::text order by ordinal_position) from information_schema.columns
           where table_schema = 'private' and table_name = 'tabling_sessions') = array['id', 'label', 'started_at', 'ended_at', 'joined'], 'tabling: nothing about who';
end $$;

set local role authenticated;
select pg_temp.act_as(971);
do $$ declare q text; begin
  foreach q in array array['select public.start_tabling(''x'')', 'select public.end_tabling(gen_random_uuid())', 'select public.tabling_sessions()'] loop
    begin execute q; assert false, 'tabling: a member can ' || q;
    exception when insufficient_privilege then null; end;
  end loop;
end $$;

select pg_temp.act_as(979);
do $$ declare a uuid; r jsonb; q text; begin
  assert public.tabling_sessions() = '[]', 'tabling: none yet';
  foreach q in array array['', ' !! ', 'Unknown', null] loop
    begin perform public.start_tabling(q); assert false, 'tabling: started with ' || coalesce(q, 'null');
    exception when invalid_parameter_value then null; end;
  end loop;
  a := public.start_tabling(' Winterfest 27! ');
  assert public.start_tabling('winterfest-27') = a, 'tabling: a second start gets the same one';
  perform public.start_tabling('other-table');
  r := public.tabling_sessions();
  assert jsonb_array_length(r) = 2, 'tabling: two tables at once';
end $$;

-- One sign-up with the label, one with the other label, one with none, one twice.
select pg_temp.act_as(971); select public.finish_sign_up('winterfest-27'); select public.finish_sign_up('winterfest-27');
select pg_temp.act_as(972); select public.finish_sign_up('other-table');
select pg_temp.act_as(973); select public.finish_sign_up(null);
select pg_temp.act_as(979);
do $$ declare r jsonb; begin
  select jsonb_object_agg(x ->> 'label', x -> 'joined') into r from jsonb_array_elements(public.tabling_sessions()) x;
  assert r = '{"winterfest-27": 1, "other-table": 1}', 'tabling: live counts ' || r::text;
  perform public.end_tabling((x ->> 'id')::uuid) from jsonb_array_elements(public.tabling_sessions()) x where x ->> 'label' = 'winterfest-27';
  select x into r from jsonb_array_elements(public.tabling_sessions()) x where x ->> 'label' = 'winterfest-27';
  assert r -> 'joined' = 'null' and (r -> 'few')::boolean and r ->> 'ended_at' is not null, 'tabling: a small finished count isn''t given ' || r::text;
end $$;

-- Just after the end still counts; more than 30 minutes after doesn't.
select pg_temp.act_as(974); select public.finish_sign_up('winterfest-27');
select pg_temp.act_as(975); select public.finish_sign_up('winterfest-27');
reset role;
update private.tabling_sessions set started_at = now() - interval '3 hours', ended_at = now() - interval '31 minutes' where label = 'winterfest-27';
set local role authenticated;
select pg_temp.act_as(976); select public.finish_sign_up('winterfest-27');
select pg_temp.act_as(979);
do $$ declare r jsonb; a uuid; e text; begin
  select x into r from jsonb_array_elements(public.tabling_sessions()) x where x ->> 'label' = 'winterfest-27';
  assert (r ->> 'joined')::int = 3 and not (r -> 'few')::boolean, 'tabling: finished count ' || r::text;
  e := r ->> 'ended_at';
  perform public.end_tabling((r ->> 'id')::uuid);
  select x ->> 'ended_at' into e from jsonb_array_elements(public.tabling_sessions()) x where x ->> 'id' = r ->> 'id' and x ->> 'ended_at' = e;
  assert e is not null, 'tabling: ending again changes nothing';
  a := public.start_tabling('winterfest-27');
  assert a <> (r ->> 'id')::uuid, 'tabling: the label can be used again';
end $$;
select pg_temp.act_as(977); select public.finish_sign_up('winterfest-27');
reset role;
do $$ begin
  assert (select array_agg(joined order by started_at) from private.tabling_sessions where label = 'winterfest-27') = array[3, 1], 'tabling: counts go to the newest';
  assert (select joined from private.join_sources where label = 'winterfest-27') = 5, 'tabling: the week''s count has them all';
end $$;

-- Left running: over after 12 hours, and the label is free again.
update private.tabling_sessions set started_at = now() - interval '13 hours' where label = 'other-table';
set local role authenticated;
select pg_temp.act_as(978); select public.finish_sign_up('other-table');
select pg_temp.act_as(979);
do $$ declare r jsonb; begin
  select x into r from jsonb_array_elements(public.tabling_sessions()) x where x ->> 'label' = 'other-table';
  assert (r ->> 'ended_at')::timestamptz = now() - interval '1 hour', 'tabling: over after 12 hours ' || r::text;
  assert public.start_tabling('other-table') <> (r ->> 'id')::uuid, 'tabling: free again after 12 hours';
end $$;
reset role;
do $$ begin
  assert (select array_agg(joined order by started_at) from private.tabling_sessions where label = 'other-table') = array[1, 0], 'tabling: nothing counted after it was over';
end $$;

-- The projector timer: officers run it, screens only see it.
insert into public.events (title, starts_at, ends_at, checkin_open) values ('Timer Night', now() - interval '1 hour', now() + interval '1 hour', true);
select set_config('test.pt', (select id::text from public.events where title = 'Timer Night'), true);
create function pg_temp.pt() returns uuid language sql as $$ select current_setting('test.pt')::uuid $$;
create function pg_temp.pt_timer() returns jsonb language sql as $$ select nullif(public.projector_view(pg_temp.pt()) -> 'timer', 'null') $$;
create function pg_temp.pt_do(a text, s int default null) returns jsonb language plpgsql as $$ begin
  perform public.control_projector_timer(pg_temp.pt(), a, s);
  return pg_temp.pt_timer();
end $$;
create function pg_temp.pt_near(t jsonb, ms int) returns boolean language sql as $$ select (t ->> 'left_ms')::int between ms - 5000 and ms $$;
grant execute on function pg_temp.pt(), pg_temp.pt_timer(), pg_temp.pt_do(text, int), pg_temp.pt_near(jsonb, int) to authenticated;

select pg_temp.k_as(3);
set local role authenticated;
do $$ begin
  assert pg_temp.k_err(format('select public.control_projector_timer(%L, %L, 60)', pg_temp.pt(), 'start')) = '42501', 'timer: members can''t';
end $$;
reset role;
do $$ begin
  assert not has_function_privilege('anon', 'public.control_projector_timer(uuid,text,integer)', 'execute')
     and not has_function_privilege('authenticated', 'private.projector_timer(public.event_projector)', 'execute'), 'timer: officers only';
end $$;

select pg_temp.k_as(2);
set local role authenticated;
do $$ declare t jsonb; bad text; begin
  assert pg_temp.pt_timer() is null, 'timer: none at first';
  foreach bad in array array['4', '10801', 'null'] loop
    assert pg_temp.k_err(format('select public.control_projector_timer(%L, %L, %s)', pg_temp.pt(), 'start', bad)) = '22023', 'timer: refuses ' || bad;
  end loop;
  assert pg_temp.k_err(format('select public.control_projector_timer(%L, %L)', pg_temp.pt(), 'explode')) = '22023', 'timer: only known actions';
  assert pg_temp.k_err(format('select public.control_projector_timer(%L, %L)', pg_temp.pt(), 'add')) = 'P0001', 'timer: nothing to add to';
  t := pg_temp.pt_do('stop');
  assert t is null, 'timer: stopping none is fine';

  t := pg_temp.pt_do('start', 300);
  assert (t ->> 'running')::boolean and (t ->> 'big')::boolean and not (t ->> 'muted')::boolean and pg_temp.pt_near(t, 300000), 'timer: starts, filling the check-in screen ' || t::text;
  assert (public.projector_status(pg_temp.pt()) #>> '{projector,timer,running}')::boolean, 'timer: the remote sees it';
  t := pg_temp.pt_do('add');
  assert pg_temp.pt_near(t, 360000), 'timer: a minute more';
  t := pg_temp.pt_do('pause');
  assert not (t ->> 'running')::boolean and pg_temp.pt_near(t, 360000) and pg_temp.pt_do('pause') = t, 'timer: pauses, once';
  t := pg_temp.pt_do('add');
  assert not (t ->> 'running')::boolean and pg_temp.pt_near(t, 420000), 'timer: a minute more while paused';
  t := pg_temp.pt_do('resume');
  assert (t ->> 'running')::boolean and pg_temp.pt_near(t, 420000), 'timer: goes on';
  assert not (pg_temp.pt_do('corner') ->> 'big')::boolean and (pg_temp.pt_do('big') ->> 'big')::boolean, 'timer: corner and full';
  assert (pg_temp.pt_do('mute') ->> 'muted')::boolean and not (pg_temp.pt_do('unmute') ->> 'muted')::boolean, 'timer: mute';
  t := pg_temp.pt_do('start', 10800);
  assert pg_temp.pt_near(pg_temp.pt_do('add'), 10800000), 'timer: never over 3 hours';
  t := pg_temp.pt_do('pause');
  assert pg_temp.pt_near(pg_temp.pt_do('add'), 10800000), 'timer: nor while paused';

  -- Showing something else moves it to the corner; starting over something else starts it there.
  perform public.set_event_team_count(pg_temp.pt(), 2);
  perform public.set_projector(pg_temp.pt(), 'teams');
  t := pg_temp.pt_timer();
  assert t is not null and not (t ->> 'big')::boolean, 'timer: in the corner once something is picked';
  assert not (pg_temp.pt_do('start', 60) ->> 'big')::boolean, 'timer: starts in the corner over teams';
  assert pg_temp.pt_do('stop') is null, 'timer: stops';
  assert public.projector_view(pg_temp.pt()) ->> 'view' = 'teams', 'timer: the rest stays as it was';
  t := pg_temp.pt_do('start', 60);
end $$;
reset role;

-- At zero it says so for a minute, can be given more time, then leaves by itself.
update public.event_projector set timer_ends_at = clock_timestamp() - interval '10 seconds' where event_id = pg_temp.pt();
set local role authenticated;
do $$ declare t jsonb := pg_temp.pt_timer(); begin
  assert (t ->> 'left_ms')::int < 0 and (pg_temp.pt_do('pause') ->> 'running')::boolean, 'timer: over, and there''s nothing to pause';
  assert pg_temp.pt_near(pg_temp.pt_do('add'), 60000), 'timer: a minute from zero';
end $$;
reset role;
update public.event_projector set timer_ends_at = clock_timestamp() - interval '61 seconds' where event_id = pg_temp.pt();
set local role authenticated;
do $$ begin
  assert pg_temp.pt_timer() is null, 'timer: gone a minute after zero';
  assert pg_temp.k_err(format('select public.control_projector_timer(%L, %L)', pg_temp.pt(), 'add')) = 'P0001', 'timer: and it stays gone';
end $$;
reset role;

-- Screens hear of it, and a cancelled event has none.
do $$ declare n int; begin
  delete from realtime.messages;
  update public.event_projector set timer_ends_at = now() + interval '5 minutes' where event_id = pg_temp.pt();
  select count(*) into n from realtime.messages where private and payload - 'id' = '{}'::jsonb and topic = 'projector:' || pg_temp.pt();
  assert n = 1, 'timer: one empty message';
  update public.events set state = 'cancelled' where id = pg_temp.pt();
end $$;
set local role authenticated;
do $$ begin
  assert pg_temp.pt_timer() is null, 'timer: none once cancelled';
  assert pg_temp.k_err(format('select public.control_projector_timer(%L, %L, 60)', pg_temp.pt(), 'start')) = 'P0001', 'timer: can''t start once cancelled';
end $$;
reset role;

-- The recap link: officers set it, everyone reads it, only Instagram and TikTok, and it's logged.
insert into public.events (title, starts_at, ends_at) values ('Recap Night', now() - interval '3 hours', now() - interval '1 hour');
select set_config('test.rc', (select id::text from public.events where title = 'Recap Night'), true);
create function pg_temp.rc_set(u text) returns text language sql as $$ select format('update public.events set recap_url = %L where id = %L', u, current_setting('test.rc')) $$;
grant execute on function pg_temp.rc_set(text) to anon, authenticated;
select pg_temp.k_as(3);
set local role authenticated;
do $$ declare n int; begin
  execute pg_temp.rc_set('https://www.instagram.com/p/member/');
  get diagnostics n = row_count;
  assert n = 0, 'recap: members change nothing';
end $$;
reset role;
select pg_temp.k_as(2);
set local role authenticated;
do $$ declare u text; begin
  foreach u in array array['https://www.instagram.com/p/Abc_1-2/', 'https://instagram.com/reel/x?igsh=a%3D', 'https://www.tiktok.com/@robloxatum/video/123', 'https://vm.tiktok.com/ZMabc/', 'https://tiktok.com/t/x'] loop
    assert pg_temp.k_err(pg_temp.rc_set(u)) = 'ok', 'recap: takes ' || u;
  end loop;
  foreach u in array array['http://www.instagram.com/p/x', 'https://instagram.com', 'https://instagram.com/', 'https://instagram.com.evil.example/p/x', 'https://evil.example/instagram.com/p/x', 'https://evilinstagram.com/p/x',
    'https://instagram.com@evil.example/x', 'https://youtube.com/x', 'javascript:alert(1)', '', 'https://instagram.com/p/x y', 'https://instagram.com/p/"x', E'https://instagram.com/p/x\nhttps://evil.example', 'https://instagram.com/' || repeat('x', 300)] loop
    assert pg_temp.k_err(pg_temp.rc_set(u)) = '23514', 'recap: refuses ' || u;
  end loop;
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.events where id = current_setting('test.rc')::uuid and recap_url = 'https://tiktok.com/t/x') = 1, 'recap: the last good one stays';
  assert exists (select 1 from private.audit_log l where l.event_id = current_setting('test.rc')::uuid and l.action = 'event_edited'
    and l.details -> 'changes' = '[{"field": "recap", "from": "https://vm.tiktok.com/ZMabc/", "to": "https://tiktok.com/t/x"}]'), 'recap: the log has the old and new link';
end $$;
select set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true);
set local role anon;
do $$ begin
  assert (select recap_url from public.events where id = current_setting('test.rc')::uuid) = 'https://tiktok.com/t/x', 'recap: signed-out visitors can read it';
  assert pg_temp.k_err(pg_temp.rc_set('https://instagram.com/p/x')) = '42501', 'recap: and not change it';
end $$;
reset role;

-- ---------------------------------------------------------------------------
-- One live channel per event (20270117000000)
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true);
do $$
declare e uuid := gen_random_uuid(); other uuid := gen_random_uuid();
begin
  insert into public.events (id, title, location, starts_at, ends_at, checkin_open) values
    (e, 'Channel Night', 'BBB', now() - interval '1 hour', now() + interval '2 hours', true),
    (other, 'Other Night', 'BBB', now() - interval '1 hour', now() + interval '2 hours', true);
  perform set_config('test.ch', e::text, true), set_config('test.ch_other', other::text, true);
  insert into public.attendance (event_id, user_id) select e, id from public.profiles where id = pg_temp.k_user(3);
  delete from realtime.messages;
end $$;

-- What an officer's own changes send.
select pg_temp.k_as(2);
set local role authenticated;
select public.set_event_team_count(current_setting('test.ch')::uuid, 2);
select public.update_event_team_settings(current_setting('test.ch')::uuid, null, true, null);
reset role;
do $$ declare e text := current_setting('test.ch'); begin
  assert exists (select 1 from realtime.messages where topic = 'event:' || e and event = 'team' and private and payload - 'id' = '{}'::jsonb), 'event channel: an officer''s team change, empty and private';
  assert exists (select 1 from realtime.messages where topic = 'team:' || e and event = 'changed'), 'event channel: the old channel still hears it';
  delete from realtime.messages where topic like 'team:%' or event = 'team';
end $$;

-- Someone placed as they check in: on a team, and no team message at all.
insert into public.attendance (event_id, user_id) select current_setting('test.ch')::uuid, pg_temp.k_user(5);
do $$ declare e text := current_setting('test.ch'); begin
  assert exists (select 1 from public.event_team_members where event_id = e::uuid and user_id = pg_temp.k_user(5)), 'auto-assign: still placed';
  assert not exists (select 1 from realtime.messages where topic = 'team:' || e or event = 'team'), 'auto-assign: no message to the room';
  assert coalesce(current_setting('app.placing_on_check_in', true), '') = '', 'auto-assign: the mark is cleared';
end $$;
-- The person who had to wait their turn.
select pg_temp.k_as(3);
set local role authenticated;
select public.place_me_on_team(current_setting('test.ch')::uuid);
reset role;
do $$ declare e text := current_setting('test.ch'); begin
  assert exists (select 1 from public.event_team_members where event_id = e::uuid and user_id = pg_temp.k_user(3)), 'place_me_on_team: placed';
  assert not exists (select 1 from realtime.messages where topic = 'team:' || e or event = 'team'), 'place_me_on_team: no message to the room';
  assert coalesce(current_setting('app.placing_on_check_in', true), '') = '', 'place_me_on_team: the mark is cleared';
  assert not has_function_privilege('anon', 'public.place_me_on_team(uuid)', 'execute')
     and has_function_privilege('authenticated', 'public.place_me_on_team(uuid)', 'execute'), 'place_me_on_team: signed in only';
  assert not has_function_privilege('authenticated', 'private.tell_event(uuid, text)', 'execute')
     and not has_function_privilege('anon', 'private.tell_event(uuid, text)', 'execute'), 'tell_event: nobody calls it';
end $$;
-- An officer's change straight after is sent again.
update public.event_teams set name = 'Loud' where event_id = current_setting('test.ch')::uuid;
do $$ begin
  assert exists (select 1 from realtime.messages where topic = 'event:' || current_setting('test.ch') and event = 'team'), 'event channel: sent again afterwards';
  -- One message under each name below, so "hears nothing" means refused.
  insert into realtime.messages (topic, extension, payload, event, private)
    select t, 'broadcast', '{}'::jsonb, 'poll', true from unnest(array['event:' || current_setting('test.ch_other'), 'event:', 'event:x', 'event:not-a-uuid',
      'event:' || current_setting('test.ch') || 'x', 'event:' || upper(current_setting('test.ch')) || ' ', 'event:zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz', 'event']) t;
end $$;

create function pg_temp.ch_hears(p_topic text) returns integer language plpgsql as $$
begin
  perform set_config('realtime.topic', p_topic, true);
  return (select count(*) from realtime.messages where topic = p_topic);
end $$;
grant execute on function pg_temp.ch_hears(text) to anon, authenticated;

select pg_temp.k_as(3);
set local role authenticated;
do $$ declare t text; begin
  assert pg_temp.ch_hears('event:' || current_setting('test.ch')) > 0, 'event channel: checked in, hears it';
  assert pg_temp.ch_hears('event:' || current_setting('test.ch_other')) = 0, 'event channel: not checked in there, refused';
end $$;
reset role;
-- Names that aren't an event: refused, with no error, for members and officers.
do $$ declare who integer; t text; begin
  foreach who in array array[3, 2] loop
    perform pg_temp.k_as(who);
    set local role authenticated;
    foreach t in array array['event:', 'event:x', 'event:not-a-uuid', 'event:' || current_setting('test.ch') || 'x', 'event:' || upper(current_setting('test.ch')) || ' ', 'event:zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz', 'event'] loop
      assert pg_temp.ch_hears(t) = 0, 'event channel: refuses "' || t || '"';
    end loop;
    reset role;
  end loop;
end $$;
select pg_temp.k_as(2);
set local role authenticated;
do $$ begin
  assert pg_temp.ch_hears('event:' || current_setting('test.ch_other')) = 1, 'event channel: officers hear any event';
end $$;
reset role;

select 'ALL SECURITY TESTS PASSED' as result;

rollback;
