-- Two things:
--
-- 1. "Delete account" (officers' member page, owner only):
--    public.owner_delete_account() turns off a member's sign-in and removes
--    their optional data. Their name, uniqname, email and attendance stay: the
--    club has to be able to verify attendance with the university, so
--    attendance is never deleted by this. Members ask for it by email.
-- 2. RSVP rate limit: at most 20 RSVP changes per member per 10 minutes.
--
-- WHY THE ROWS STAY: attendance -> profiles -> auth.users are foreign keys that
-- cascade, so deleting the sign-in account would delete the attendance. The
-- profile is marked deactivated and the sign-in account is banned instead.
--
-- WHAT DELETING AN ACCOUNT DOES
--   removed   nickname, Roblox username and ID, RSVPs, push devices,
--             live-question answers, team spots, skipped raffle draws, officer
--             role, Google picture link, rate-limit times, sessions.
--   unlinked  poll_voters: the row stays with no member, so a poll's "N voted"
--             still matches its votes (which never had a voter).
--   kept      name, uniqname, email, joined date, and attendance unchanged
--             (manual entries and who added them too), counted everywhere;
--             raffle wins (prize records, for funding).
--
-- The code deployed before this keeps working: nothing it calls changes shape.

-------------------------------------------------------------------------------
-- 1. A deactivated profile
-------------------------------------------------------------------------------

-- Set only by owner_delete_account(): members have column-level update grants,
-- and this column isn't in them.
alter table public.profiles add column deactivated_at timestamptz;

-- The check behind every member and officer function and policy. Now also false
-- for a deactivated account, so an access token issued before the deletion
-- (valid for up to an hour) can't check in, RSVP, answer, vote or act as an
-- officer. SECURITY DEFINER so it can read the profile whoever calls it.
create or replace function private.is_umich()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(lower(auth.jwt() ->> 'email') like '%@umich.edu', false)
     and not exists (
       select 1 from public.profiles p
        where p.id = (select auth.uid()) and p.deactivated_at is not null
     )
$$;

-- Officers' member list: which accounts were deleted. (Columns can only be
-- added at the end of a view.)
create or replace view public.member_attendance
with (security_invoker = true)
as
select
  p.id,
  p.uniqname,
  p.full_name,
  p.roblox_username,
  p.is_officer,
  p.created_at,
  count(a.event_id)::int as total_attendance,
  max(a.checked_in_at) as last_checked_in_at,
  p.roblox_user_id,
  p.nickname,
  p.is_owner,
  p.deactivated_at
from public.profiles p
left join public.attendance a on a.user_id = p.id
group by p.id;

-------------------------------------------------------------------------------
-- 2. Delete a member's account (owner only)
-------------------------------------------------------------------------------

-- Owners only. An owner's account can't be deleted (their own or another
-- owner's), so the club can't lose its owner this way.
create function public.owner_delete_account(p_user_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_is_owner boolean;
begin
  if not private.is_owner() then
    raise exception 'Only the owner can delete an account' using errcode = '42501';
  end if;

  -- Locked, so they can't become an owner between this check and the update.
  select p.is_owner into v_is_owner from public.profiles p where p.id = p_user_id for update;
  if not found then
    raise exception 'Member not found' using errcode = 'P0002';
  end if;
  if v_is_owner then
    raise exception 'The owner''s account can''t be deleted' using errcode = 'P0001';
  end if;

  update public.profiles
     set deactivated_at = coalesce(deactivated_at, now()),
         nickname = null, roblox_username = null, roblox_user_id = null,
         is_officer = false
   where id = p_user_id;

  delete from public.event_rsvps where user_id = p_user_id;
  delete from public.push_subscriptions where user_id = p_user_id;
  delete from public.question_answers where sender_id = p_user_id;
  delete from public.event_team_members where user_id = p_user_id;
  -- Wins stay: they're the club's prize records.
  delete from public.raffle_draws where winner_user_id = p_user_id and status = 'skipped';
  update public.poll_voters set user_id = null where user_id = p_user_id;
  delete from private.checkin_failures where user_id = p_user_id;
  delete from private.roblox_lookups where user_id = p_user_id;
  delete from private.rsvp_changes where user_id = p_user_id;

  -- Sign-in off, on every device: no new sign-ins, no session refreshes. A far
  -- date, not 'infinity', which Supabase Auth can't read.
  update auth.users
     set banned_until = now() + interval '100 years',
         raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) - 'avatar_url' - 'picture'
   where id = p_user_id;
  update auth.identities
     set identity_data = identity_data - 'avatar_url' - 'picture'
   where user_id = p_user_id;
  delete from auth.sessions where user_id = p_user_id;
end;
$$;

revoke execute on function public.owner_delete_account(uuid) from public, anon;
grant execute on function public.owner_delete_account(uuid) to authenticated;

-------------------------------------------------------------------------------
-- 3. Raffles: deleted accounts are never drawn
-------------------------------------------------------------------------------

-- Same as 20261214000000 plus the last line. (They are still in attendance.)
create or replace function private.raffle_eligible(p_event_id uuid)
returns table (user_id uuid)
language sql
stable
set search_path = ''
as $$
  select a.user_id
    from public.attendance a
    join public.profiles p on p.id = a.user_id
   where a.event_id = p_event_id
     and not p.is_officer
     and not p.is_owner
     and p.deactivated_at is null
$$;

-------------------------------------------------------------------------------
-- 4. Teams: deleted accounts are never put on one
-------------------------------------------------------------------------------

-- The backstop, whatever does the writing. (Auto-assign catches the error, so
-- it never blocks attendance.)
create function private.refuse_deactivated_team_member()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.profiles p where p.id = new.user_id and p.deactivated_at is not null) then
    raise exception 'That member deleted their account' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke execute on function private.refuse_deactivated_team_member() from public, anon, authenticated;

create trigger event_team_members_refuse_deactivated
  before insert or update on public.event_team_members
  for each row execute function private.refuse_deactivated_team_member();

-------------------------------------------------------------------------------
-- 5. Teams: shuffle, newcomers and the officers' overview leave them out
-------------------------------------------------------------------------------

-- Same as 20261222000000 plus "p.deactivated_at is null" where people are picked.
create or replace function public.shuffle_event_teams(p_event_id uuid)
returns uuid[]
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_settings public.event_team_settings;
  v_people uuid[];
  v_team_ids uuid[];
  v_caps integer[];
  v_targets integer[];
  v_slots uuid[] := '{}';
  v_count integer;
begin
  if not private.is_officer() then
    raise exception 'Only officers can assign teams' using errcode = '42501';
  end if;
  if not exists (select 1 from public.events where id = p_event_id) then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  perform private.lock_event_teams(p_event_id);
  v_settings := private.ensure_team_settings(p_event_id);
  if v_settings.locked then
    raise exception 'Teams are locked. Unlock them to reshuffle' using errcode = 'P0001';
  end if;
  if (select count(*) from public.event_teams where event_id = p_event_id) < 2 then
    raise exception 'Choose the number of teams first' using errcode = 'P0001';
  end if;

  delete from public.event_team_members where event_id = p_event_id;

  -- Officers (if included) first, then members; each group in a secure random order.
  v_people := private.secure_shuffle(array(
      select a.user_id
        from public.attendance a
        join public.profiles p on p.id = a.user_id
       where a.event_id = p_event_id and v_settings.include_officers and p.is_officer and p.deactivated_at is null
       order by a.user_id))
    || private.secure_shuffle(array(
      select a.user_id
        from public.attendance a
        join public.profiles p on p.id = a.user_id
       where a.event_id = p_event_id and not p.is_officer and p.deactivated_at is null
       order by a.user_id));

  -- The teams in a secure random order, with their limits and shares.
  v_team_ids := private.secure_shuffle(array(
    select t.id from public.event_teams t where t.event_id = p_event_id order by t.position
  ));
  v_caps := array(
    select t.max_size::integer
      from unnest(v_team_ids) with ordinality as o(id, i)
      join public.event_teams t on t.id = o.id
     order by o.i
  );
  v_targets := private.team_targets(v_caps, cardinality(v_people));

  -- Places in rounds: round r has a place on every team whose share is >= r.
  for r in 1..coalesce((select max(x) from unnest(v_targets) x), 0) loop
    for i in 1..cardinality(v_team_ids) loop
      if v_targets[i] >= r then
        v_slots := v_slots || v_team_ids[i];
      end if;
    end loop;
  end loop;

  v_count := cardinality(v_slots);
  insert into public.event_team_members (event_id, user_id, team_id)
  select p_event_id, v_people[k], v_slots[k]
    from generate_series(1, v_count) as k;
  return coalesce(v_people[1:v_count], '{}');
end;
$$;

create or replace function public.assign_event_team_newcomers(p_event_id uuid)
returns uuid[]
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_settings public.event_team_settings;
  v_user uuid;
  v_placed uuid[] := '{}';
begin
  if not private.is_officer() then
    raise exception 'Only officers can assign teams' using errcode = '42501';
  end if;
  if not exists (select 1 from public.events where id = p_event_id) then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  perform private.lock_event_teams(p_event_id);
  v_settings := private.ensure_team_settings(p_event_id);
  if (select count(*) from public.event_teams where event_id = p_event_id) < 2 then
    raise exception 'Choose the number of teams first' using errcode = 'P0001';
  end if;

  for v_user in
    select a.user_id
      from public.attendance a
      join public.profiles p on p.id = a.user_id
     where a.event_id = p_event_id
       and p.deactivated_at is null
       and (v_settings.include_officers or not p.is_officer)
       and not exists (select 1 from public.event_team_members m where m.event_id = a.event_id and m.user_id = a.user_id)
     order by a.checked_in_at, a.user_id
  loop
    exit when private.assign_to_smallest_team(p_event_id, v_user) is null;
    v_placed := v_placed || v_user;
  end loop;
  return v_placed;
end;
$$;

create or replace function public.event_teams_overview(p_event_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_include_officers boolean := coalesce(
    (select s.include_officers from public.event_team_settings s where s.event_id = p_event_id), false);
  v_waiting integer;
  v_room bigint;
begin
  if not private.is_officer() then
    raise exception 'Only officers can see all teams' using errcode = '42501';
  end if;
  select count(*) into v_waiting
    from public.attendance a
    join public.profiles p on p.id = a.user_id
   where a.event_id = p_event_id
     and p.deactivated_at is null
     and (v_include_officers or not p.is_officer)
     and not exists (select 1 from public.event_team_members m where m.event_id = a.event_id and m.user_id = a.user_id);
  select case when count(*) = 0 or bool_or(t.max_size is null) then null
              else sum(greatest(t.max_size - (select count(*) from public.event_team_members m where m.team_id = t.id), 0)) end
    into v_room
    from public.event_teams t
   where t.event_id = p_event_id;
  return jsonb_build_object(
    'settings', coalesce(
      (select jsonb_build_object('locked', s.locked, 'auto_assign', s.auto_assign, 'include_officers', s.include_officers)
         from public.event_team_settings s where s.event_id = p_event_id),
      jsonb_build_object('locked', false, 'auto_assign', false, 'include_officers', false)),
    'teams', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', t.id, 'position', t.position, 'name', t.name, 'color', t.color, 'url', t.url,
               'max_size', t.max_size,
               'members', coalesce((
                 select jsonb_agg(jsonb_build_object(
                          'user_id', p.id, 'full_name', p.full_name, 'nickname', p.nickname,
                          'uniqname', p.uniqname, 'is_officer', p.is_officer)
                        order by p.full_name, p.uniqname)
                   from public.event_team_members m
                   join public.profiles p on p.id = m.user_id
                  where m.team_id = t.id
               ), '[]'::jsonb))
             order by t.position)
        from public.event_teams t
       where t.event_id = p_event_id
    ), '[]'::jsonb),
    'unassigned', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', p.id, 'full_name', p.full_name, 'nickname', p.nickname,
               'uniqname', p.uniqname, 'is_officer', p.is_officer)
             order by a.checked_in_at, p.id)
        from public.attendance a
        join public.profiles p on p.id = a.user_id
       where a.event_id = p_event_id
         and p.deactivated_at is null
         and not exists (select 1 from public.event_team_members m where m.event_id = a.event_id and m.user_id = a.user_id)
    ), '[]'::jsonb),
    'dont_fit', case when v_room is null then 0 else greatest(v_waiting - v_room, 0) end
  );
end;
$$;

-------------------------------------------------------------------------------
-- 6. RSVP rate limit
-------------------------------------------------------------------------------

-- When a member changed an RSVP (not which event). Not exposed through the
-- API. Times older than 10 minutes go at the member's next change.
create table private.rsvp_changes (
  user_id uuid not null references auth.users (id) on delete cascade,
  changed_at timestamptz not null default now()
);
create index rsvp_changes_user_idx on private.rsvp_changes (user_id, changed_at);
alter table private.rsvp_changes enable row level security;
revoke all on private.rsvp_changes from public, anon, authenticated;

create function private.limit_rsvp_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_max constant int := 20;
  c_window constant interval := interval '10 minutes';
  v_uid uuid := (select auth.uid());
begin
  -- Only a member's own taps count. Not cascades (an event being deleted runs
  -- this inside another trigger), not SQL without a member, and not the RSVPs
  -- owner_delete_account() removes (they're someone else's).
  if v_uid is not null and pg_trigger_depth() = 1
     and v_uid = (case when tg_op = 'DELETE' then old.user_id else new.user_id end) then
    -- One change at a time per member, so a parallel burst can't slip past.
    perform pg_advisory_xact_lock(hashtextextended('rsvp_changes:' || v_uid::text, 0));
    delete from private.rsvp_changes where user_id = v_uid and changed_at <= now() - c_window;
    if (select count(*) from private.rsvp_changes where user_id = v_uid) >= c_max then
      raise exception 'rate_limited' using errcode = 'P0001';
    end if;
    insert into private.rsvp_changes (user_id) values (v_uid);
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

revoke execute on function private.limit_rsvp_changes() from public, anon, authenticated;

create trigger event_rsvps_limit_changes
  before insert or delete on public.event_rsvps
  for each row execute function private.limit_rsvp_changes();
