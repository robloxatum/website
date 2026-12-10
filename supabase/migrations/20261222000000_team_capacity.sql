-- Team capacity and officer spreading.
--
-- * event_teams.max_size: an optional limit per team (null = no limit, else
--   1–200), set by officers with set_event_team_max(). Lowering it below a
--   team's size takes nobody off (the team just shows as over, e.g. 22/20).
-- * Randomly assign / Reshuffle (shuffle_event_teams): as even as possible
--   without going over any team's limit. Teams with a low limit are filled to
--   it and the rest spread evenly over the others ("water filling"). If there
--   are more people than room, the extra stay unassigned (event_teams_overview
--   reports how many as dont_fit, for "N people don't fit").
--   With include_officers, officers are placed first, round-robin: every team
--   gets one before any team gets two. Officers count toward the limit.
--   Still only private.secure_random_below() (through secure_shuffle()).
-- * Assign newcomers and auto-assign (private.assign_to_smallest_team): the
--   smallest team that still has room; if none has room they stay unassigned.
--   The auto-assign trigger is unchanged and still can never block or fail a
--   check-in.
-- * Moving someone into a full team (move_event_team_member, and the owner's
--   owner_add_to_team) is refused with "Red is full (20/20)" (hint
--   team_full) unless p_override is true: the officer is asked "Move anyway?"
--   and can go over the limit.
-- * Same access as before: no table grants; officers only (owner only for
--   owner_add_to_team). Members still see only their own team.

-------------------------------------------------------------------------------
-- The limit
-------------------------------------------------------------------------------

-- Keep in step with TEAM_MAX_SIZE in src/lib/teams.ts.
alter table public.event_teams
  add column max_size smallint
    constraint event_teams_max_size_check check (max_size is null or max_size between 1 and 200);

-- Set or clear (null) a team's limit. Allowed while locked; takes nobody off.
create or replace function public.set_event_team_max(p_team_id uuid, p_max integer)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_event uuid;
begin
  if not private.is_officer() then
    raise exception 'Only officers can set team sizes' using errcode = '42501';
  end if;
  if p_max is not null and p_max not between 1 and 200 then
    raise exception 'A team''s limit is 1 to 200 people' using errcode = '22023';
  end if;
  select event_id into v_event from public.event_teams where id = p_team_id;
  if v_event is null then
    raise exception 'Team not found' using errcode = 'P0002';
  end if;
  perform private.lock_event_teams(v_event);
  update public.event_teams set max_size = p_max, updated_at = now() where id = p_team_id;
end;
$$;

-------------------------------------------------------------------------------
-- Placing one person: the smallest team that still has room
-------------------------------------------------------------------------------

-- Puts one checked-in member on the event's smallest team that still has
-- room (a tie is broken with private.secure_random_below()). Returns the
-- team, or null (and places nobody) if the event has no teams or every team
-- is full. The caller holds private.lock_event_teams().
create or replace function private.assign_to_smallest_team(p_event_id uuid, p_user_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_smallest uuid[];
  v_team uuid;
begin
  with sizes as (
    select t.id, t.position, t.max_size,
           (select count(*) from public.event_team_members m where m.team_id = t.id) as n
      from public.event_teams t
     where t.event_id = p_event_id
  ), with_room as (
    select * from sizes where max_size is null or n < max_size
  )
  select array_agg(id order by position) into v_smallest
    from with_room
   where n = (select min(n) from with_room);
  if v_smallest is null then
    return null;
  end if;
  v_team := v_smallest[1 + private.secure_random_below(cardinality(v_smallest))];
  insert into public.event_team_members (event_id, user_id, team_id)
  values (p_event_id, p_user_id, v_team)
  on conflict (event_id, user_id) do nothing;
  return v_team;
end;
$$;

-------------------------------------------------------------------------------
-- Randomly assign / Reshuffle
-------------------------------------------------------------------------------

-- How many people each team gets (same order as p_caps; null = no limit):
-- p_people placed as evenly as possible without going over any limit. Finds
-- the lowest level L where the teams, each filled to L or its limit, hold
-- everyone who fits; every team gets min(limit, L - 1), and the few left go
-- one each to the first teams (in the given, already random, order) whose
-- limit reaches L. Sizes of teams without a binding limit differ by at most 1.
create or replace function private.team_targets(p_caps integer[], p_people integer)
returns integer[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_n integer := cardinality(coalesce(p_caps, '{}'));
  v_room bigint;
  v_fit integer;
  v_level integer := 0;
  v_targets integer[] := '{}';
  v_left integer;
begin
  if v_n = 0 then
    return '{}';
  end if;
  -- Everyone fits unless every team has a limit.
  if exists (select 1 from unnest(p_caps) c where c is null) then
    v_fit := greatest(coalesce(p_people, 0), 0);
  else
    select sum(c) into v_room from unnest(p_caps) c;
    v_fit := least(greatest(coalesce(p_people, 0), 0), v_room)::integer;
  end if;
  -- The lowest level that holds them.
  while (select coalesce(sum(least(coalesce(c, v_level), v_level)), 0) from unnest(p_caps) c) < v_fit loop
    v_level := v_level + 1;
  end loop;
  if v_level = 0 then
    return array_fill(0, array[v_n]);
  end if;
  for i in 1..v_n loop
    v_targets := v_targets || least(coalesce(p_caps[i], v_level - 1), v_level - 1);
  end loop;
  v_left := v_fit - (select sum(t) from unnest(v_targets) t);
  for i in 1..v_n loop
    exit when v_left = 0;
    if p_caps[i] is null or p_caps[i] >= v_level then
      v_targets[i] := v_targets[i] + 1;
      v_left := v_left - 1;
    end if;
  end loop;
  return v_targets;
end;
$$;

-- Randomly assign (or reshuffle): clears every team, then places everyone
-- checked in (officers only if include_officers). The teams go in a secure
-- random order and each gets its share (private.team_targets()); places are
-- dealt in rounds (one place per team per round, while it has share left),
-- officers first and then members, each group in a secure random order. So
-- every team gets an officer before any team gets two, sizes are as even as
-- the limits allow, and whoever doesn't fit (members, last in line) stays
-- unassigned. Refused while locked. Returns who was placed.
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
       where a.event_id = p_event_id and v_settings.include_officers and p.is_officer
       order by a.user_id))
    || private.secure_shuffle(array(
      select a.user_id
        from public.attendance a
        join public.profiles p on p.id = a.user_id
       where a.event_id = p_event_id and not p.is_officer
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

-- Assign newcomers: everyone checked in but not on a team (officers only if
-- include_officers), in check-in order, each to the smallest team with room
-- at the time; stops when every team is full. Allowed while locked. Returns
-- who was placed.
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

-------------------------------------------------------------------------------
-- Moving into a full team: refused unless overridden
-------------------------------------------------------------------------------

-- Refuses (hint team_full) if the team is at or over its limit, not counting
-- p_user_id (already on it = no change). The caller holds the event's lock.
create or replace function private.check_team_room(p_team_id uuid, p_user_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_max integer;
  v_size integer;
begin
  select name, max_size into v_name, v_max from public.event_teams where id = p_team_id;
  if v_max is null then
    return;
  end if;
  select count(*) into v_size from public.event_team_members m where m.team_id = p_team_id and m.user_id <> p_user_id;
  if v_size >= v_max then
    raise exception '% is full (%/%)', v_name, v_size, v_max using errcode = 'P0001', hint = 'team_full';
  end if;
end;
$$;

-- Adds p_override (default false, so existing calls keep working).
drop function public.move_event_team_member(uuid, uuid, uuid);

-- Move a checked-in member to a team of the same event, or take them off
-- their team (p_team_id null). Into a full team only with p_override.
-- Allowed while locked.
create function public.move_event_team_member(
  p_event_id uuid,
  p_user_id uuid,
  p_team_id uuid,
  p_override boolean default false
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can move team members' using errcode = '42501';
  end if;
  perform private.lock_event_teams(p_event_id);
  if p_team_id is null then
    delete from public.event_team_members where event_id = p_event_id and user_id = p_user_id;
    return;
  end if;
  if not exists (select 1 from public.event_teams t where t.id = p_team_id and t.event_id = p_event_id) then
    raise exception 'Team not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.attendance a where a.event_id = p_event_id and a.user_id = p_user_id) then
    raise exception 'That member isn''t checked in to this event' using errcode = 'P0002';
  end if;
  if not coalesce(p_override, false) then
    perform private.check_team_room(p_team_id, p_user_id);
  end if;
  insert into public.event_team_members (event_id, user_id, team_id)
  values (p_event_id, p_user_id, p_team_id)
  on conflict (event_id, user_id) do update
     set team_id = excluded.team_id, assigned_at = now()
   where public.event_team_members.team_id is distinct from excluded.team_id;
end;
$$;

drop function public.owner_add_to_team(uuid, uuid, uuid);

-- Owner only: mark someone who isn't checked in as attended (through
-- owner_add_attendance(), so the same rules apply) and put them on a team, in
-- one step. Into a full team only with p_override (checked before anything
-- is recorded). Returns owner_add_attendance()'s status ('added' or
-- 'already_attended').
create function public.owner_add_to_team(
  p_event_id uuid,
  p_user_id uuid,
  p_team_id uuid,
  p_override boolean default false
)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  if not private.is_owner() then
    raise exception 'Only the owner can add someone to a team' using errcode = '42501';
  end if;
  if not exists (select 1 from public.event_teams t where t.id = p_team_id and t.event_id = p_event_id) then
    raise exception 'Team not found' using errcode = 'P0002';
  end if;
  perform private.lock_event_teams(p_event_id);
  if not coalesce(p_override, false) then
    perform private.check_team_room(p_team_id, p_user_id);
  end if;
  v_status := public.owner_add_attendance(p_event_id, p_user_id);
  insert into public.event_team_members (event_id, user_id, team_id)
  values (p_event_id, p_user_id, p_team_id)
  on conflict (event_id, user_id) do update set team_id = excluded.team_id, assigned_at = now();
  return v_status;
end;
$$;

-------------------------------------------------------------------------------
-- Officer overview: each team's limit, and how many don't fit
-------------------------------------------------------------------------------

-- As before, plus max_size per team and dont_fit: how many people who would
-- be placed (officers only if include_officers) are unassigned and can't fit
-- in the room left (0 while any team has no limit).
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
         and not exists (select 1 from public.event_team_members m where m.event_id = a.event_id and m.user_id = a.user_id)
    ), '[]'::jsonb),
    'dont_fit', case when v_room is null then 0 else greatest(v_waiting - v_room, 0) end
  );
end;
$$;

-------------------------------------------------------------------------------
-- Grants
-------------------------------------------------------------------------------

revoke execute on function private.team_targets(integer[], integer) from public, anon, authenticated;
revoke execute on function private.check_team_room(uuid, uuid) from public, anon, authenticated;

revoke execute on function public.set_event_team_max(uuid, integer) from public, anon;
revoke execute on function public.move_event_team_member(uuid, uuid, uuid, boolean) from public, anon;
revoke execute on function public.owner_add_to_team(uuid, uuid, uuid, boolean) from public, anon;
grant execute on function public.set_event_team_max(uuid, integer) to authenticated;
grant execute on function public.move_event_team_member(uuid, uuid, uuid, boolean) to authenticated;
grant execute on function public.owner_add_to_team(uuid, uuid, uuid, boolean) to authenticated;
