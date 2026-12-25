-- Still here: who is actually at the event right now. Attendance never changes.
--
-- * event_presence: a per-event marker beside a check-in: "here" or "left".
--   No row: checked in, nothing said since. Officers mark anyone checked in;
--   members mark themselves. Every mark can be undone.
-- * event_roll_calls: the event's latest roll call. Once it's over, teams use
--   only people who answered it, were marked here, or checked in, after it
--   started. Clearing it goes back to everyone who hasn't left.
-- * Left: off their team, and skipped by draws, reshuffles, newcomers,
--   auto-assign, picking a team, and the event's raffles. Back again: their old
--   team if it still has room (and wasn't redrawn), else auto-assign.
-- * Game servers and teams get an optional host, read with the link.
--
-- The site deployed before this keeps working.

-------------------------------------------------------------------------------
-- Tables (no grants, no policies: only the functions below touch them)
-------------------------------------------------------------------------------

-- Reached through attendance, like event_team_members: a foreign key to
-- profiles would break the attendance -> profiles(...) embeds.
create table public.event_presence (
  event_id uuid not null,
  user_id uuid not null,
  status text not null constraint event_presence_status_check check (status in ('here', 'left')),
  set_at timestamptz not null default now(),
  -- The team they were on when they left, to put them back.
  left_team_id uuid references public.event_teams (id) on delete set null,
  primary key (event_id, user_id),
  constraint event_presence_attendance_fkey
    foreign key (event_id, user_id) references public.attendance (event_id, user_id) on delete cascade
);
create index event_presence_left_team_idx on public.event_presence (left_team_id) where left_team_id is not null;

create table public.event_roll_calls (
  event_id uuid primary key references public.events (id) on delete cascade,
  started_at timestamptz not null default now(),
  -- When it closes by itself; ending it early moves this to now.
  ends_at timestamptz not null
);

alter table public.event_presence enable row level security;
alter table public.event_roll_calls enable row level security;
revoke all on public.event_presence from anon, authenticated;
revoke all on public.event_roll_calls from anon, authenticated;

-------------------------------------------------------------------------------
-- Who is here
-------------------------------------------------------------------------------

-- For someone checked in:
--   'left'       marked as left
--   'here'       marked here, or answered (or checked in since) the roll call
--   'waiting'    a roll call is running and they haven't answered
--   'no_answer'  the roll call ended and they didn't answer
--   'unknown'    no roll call, nothing said
create function private.presence_state(p_event_id uuid, p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p.status = 'left' then 'left'
    when r.event_id is null then case when p.status = 'here' then 'here' else 'unknown' end
    when (p.status = 'here' and p.set_at >= r.started_at) or a.checked_in_at >= r.started_at then 'here'
    when now() < r.ends_at then 'waiting'
    else 'no_answer'
  end
    from public.attendance a
    left join public.event_presence p on p.event_id = a.event_id and p.user_id = a.user_id
    left join public.event_roll_calls r on r.event_id = a.event_id
   where a.event_id = p_event_id and a.user_id = p_user_id
$$;

-- Can be put on a team.
create function private.at_event(p_event_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(private.presence_state(p_event_id, p_user_id) not in ('left', 'no_answer'), false)
$$;

create function private.roll_call_running(p_event_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.event_roll_calls r where r.event_id = p_event_id and now() < r.ends_at)
$$;

-- Marks someone checked in as here, left, or neither (null), and moves them off
-- or back onto their team. The callers check who may do it.
create function private.mark_presence(p_event_id uuid, p_user_id uuid, p_status text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_was public.event_presence;
  v_out boolean;
  v_team uuid;
begin
  if p_status = 'left' then
    perform private.lock_event_teams(p_event_id);
    select m.team_id into v_team from public.event_team_members m where m.event_id = p_event_id and m.user_id = p_user_id;
    insert into public.event_presence (event_id, user_id, status, left_team_id)
    values (p_event_id, p_user_id, 'left', v_team)
    on conflict (event_id, user_id) do update
       set status = 'left', set_at = now(), left_team_id = coalesce(excluded.left_team_id, public.event_presence.left_team_id)
     where public.event_presence.status <> 'left';
    delete from public.event_team_members where event_id = p_event_id and user_id = p_user_id;
    return;
  end if;

  v_out := not private.at_event(p_event_id, p_user_id);
  if v_out then
    perform private.lock_event_teams(p_event_id);
  end if;
  select * into v_was from public.event_presence where event_id = p_event_id and user_id = p_user_id;

  if p_status is null then
    delete from public.event_presence where event_id = p_event_id and user_id = p_user_id;
  else
    insert into public.event_presence (event_id, user_id, status)
    values (p_event_id, p_user_id, p_status)
    on conflict (event_id, user_id) do update set status = excluded.status, set_at = now(), left_team_id = null;
  end if;

  -- Back, or answered after the roll call ended.
  if v_out and private.at_event(p_event_id, p_user_id) then
    insert into public.event_team_members (event_id, user_id, team_id)
    select p_event_id, p_user_id, t.id
      from public.event_teams t
     where v_was.status = 'left' and t.id = v_was.left_team_id and t.event_id = p_event_id
       and (t.max_size is null or t.max_size > (select count(*) from public.event_team_members m where m.team_id = t.id))
    on conflict (event_id, user_id) do nothing;
    perform private.auto_place(p_event_id, p_user_id); -- does nothing if they have a team or it's off
  end if;
end;
$$;

-- Nothing puts someone who left on a team.
create function private.refuse_left_team_member()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.event_presence p where p.event_id = new.event_id and p.user_id = new.user_id and p.status = 'left') then
    raise exception 'They''re marked as left. Mark them here first' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger event_team_members_refuse_left
  before insert or update on public.event_team_members
  for each row execute function private.refuse_left_team_member();

-- A deleted account keeps its attendance, not its markers.
create function private.clear_presence_on_delete_account()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.event_presence where user_id = new.id;
  return null;
end;
$$;
create trigger profiles_clear_presence
  after update of deactivated_at on public.profiles
  for each row when (old.deactivated_at is null and new.deactivated_at is not null)
  execute function private.clear_presence_on_delete_account();

-------------------------------------------------------------------------------
-- Members
-------------------------------------------------------------------------------

-- The caller at each live event they're checked in to. Times left in seconds,
-- so a wrong clock on the phone doesn't matter.
create function public.my_event_presence()
returns table (event_id uuid, event_title text, state text, roll_call_started_at timestamptz, roll_call_ends_in integer)
language sql
stable
security definer
set search_path = ''
as $$
  select e.id, e.title, private.presence_state(e.id, a.user_id),
         r.started_at, ceil(extract(epoch from r.ends_at - now()))::integer
    from public.attendance a
    join public.events e on e.id = a.event_id
    left join public.event_roll_calls r on r.event_id = e.id and now() < r.ends_at
   where a.user_id = (select auth.uid())
     and private.is_umich()
     and e.state = 'active' and e.starts_at <= now() and now() < e.ends_at
   order by e.starts_at
$$;

-- "I'm here" (true) or "I'm leaving" (false): only ever the caller's own marker.
create function public.set_my_presence(p_event_id uuid, p_here boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if not private.is_checked_in(p_event_id) then
    raise exception 'Check in to the event first' using errcode = '42501';
  end if;
  if p_here is null then
    raise exception 'Say here or leaving' using errcode = '22023';
  end if;
  if not exists (select 1 from public.events e where e.id = p_event_id and e.state = 'active' and e.starts_at <= now() and now() < e.ends_at) then
    raise exception 'This event isn''t on right now' using errcode = 'P0001', hint = 'ended';
  end if;

  -- The same limit as RSVP and team changes: 20 in 10 minutes.
  perform pg_advisory_xact_lock(hashtextextended('rsvp_changes:' || v_uid::text, 0));
  delete from private.rsvp_changes where user_id = v_uid and changed_at <= now() - interval '10 minutes';
  if (select count(*) from private.rsvp_changes where user_id = v_uid) >= 20 then
    raise exception 'rate_limited' using errcode = 'P0001', hint = 'rate_limited';
  end if;
  insert into private.rsvp_changes (user_id) values (v_uid);

  perform private.mark_presence(p_event_id, v_uid, case when p_here then 'here' else 'left' end);
end;
$$;

-------------------------------------------------------------------------------
-- Officers
-------------------------------------------------------------------------------

-- "X here / Y checked in", the roll call, and everyone's state by id.
create function public.event_presence_overview(p_event_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can see who is here' using errcode = '42501';
  end if;
  return (
    with people as (
      select a.user_id, private.presence_state(a.event_id, a.user_id) as state
        from public.attendance a
        join public.profiles p on p.id = a.user_id
       where a.event_id = p_event_id and p.deactivated_at is null
    )
    select jsonb_build_object(
      'checked_in', (select count(*) from public.attendance a where a.event_id = p_event_id),
      'here', (select count(*) from people where state not in ('left', 'no_answer')),
      'answered', (select count(*) from people where state = 'here'),
      'roll_call', (select jsonb_build_object('started_at', r.started_at, 'running', now() < r.ends_at,
                                              'ends_in', greatest(ceil(extract(epoch from r.ends_at - now()))::integer, 0))
                      from public.event_roll_calls r where r.event_id = p_event_id),
      'states', coalesce((select jsonb_object_agg(user_id, state) from people), '{}'::jsonb))
  );
end;
$$;

create function public.set_event_presence(p_event_id uuid, p_user_id uuid, p_status text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can mark who is here' using errcode = '42501';
  end if;
  if p_status is not null and p_status not in ('here', 'left') then
    raise exception 'Mark them here or left' using errcode = '22023';
  end if;
  if not exists (select 1 from public.attendance a where a.event_id = p_event_id and a.user_id = p_user_id) then
    raise exception 'That member isn''t checked in to this event' using errcode = 'P0002';
  end if;
  perform private.mark_presence(p_event_id, p_user_id, p_status);
end;
$$;

-- Starts a roll call (again: everyone is asked again).
create function public.start_roll_call(p_event_id uuid, p_minutes integer default 3)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can start a roll call' using errcode = '42501';
  end if;
  if p_minutes is null or p_minutes not between 1 and 15 then
    raise exception 'A roll call runs 1 to 15 minutes' using errcode = '22023';
  end if;
  if not exists (select 1 from public.events e where e.id = p_event_id and e.state = 'active' and e.starts_at <= now() and now() < e.ends_at) then
    raise exception 'You can start a roll call while the event is on' using errcode = 'P0001';
  end if;
  perform private.lock_event_teams(p_event_id);
  if private.roll_call_running(p_event_id) then
    raise exception 'A roll call is already running' using errcode = 'P0001';
  end if;
  insert into public.event_roll_calls (event_id, ends_at)
  values (p_event_id, now() + make_interval(mins => p_minutes))
  on conflict (event_id) do update set started_at = now(), ends_at = excluded.ends_at;
end;
$$;

create function public.end_roll_call(p_event_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can end a roll call' using errcode = '42501';
  end if;
  perform private.lock_event_teams(p_event_id);
  update public.event_roll_calls set ends_at = now() where event_id = p_event_id and now() < ends_at;
end;
$$;

-- As if it never happened: back to everyone who hasn't left.
create function public.clear_roll_call(p_event_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can clear a roll call' using errcode = '42501';
  end if;
  perform private.lock_event_teams(p_event_id);
  delete from public.event_roll_calls where event_id = p_event_id;
end;
$$;

-- Everyone who didn't answer the roll call is marked as left. Returns how many.
create function public.mark_no_answer_left(p_event_id uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_count integer := 0;
begin
  if not private.is_officer() then
    raise exception 'Only officers can mark who is here' using errcode = '42501';
  end if;
  perform private.lock_event_teams(p_event_id);
  for v_user in
    select a.user_id from public.attendance a join public.profiles p on p.id = a.user_id
     where a.event_id = p_event_id and p.deactivated_at is null
       and private.presence_state(a.event_id, a.user_id) = 'no_answer'
  loop
    perform private.mark_presence(p_event_id, v_user, 'left');
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-------------------------------------------------------------------------------
-- Teams use only people who are here
-------------------------------------------------------------------------------

-- Same as 20261228000000, plus who is here.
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
  if private.roll_call_running(p_event_id) then
    raise exception 'A roll call is running. End it first' using errcode = 'P0001';
  end if;

  delete from public.event_team_members where event_id = p_event_id;
  -- Anyone who left doesn't go back to a team from before this draw.
  update public.event_presence set left_team_id = null where event_id = p_event_id and left_team_id is not null;

  -- Officers (if included) first, then members; each group in a secure random order.
  v_people := private.secure_shuffle(array(
      select a.user_id
        from public.attendance a
        join public.profiles p on p.id = a.user_id
       where a.event_id = p_event_id and v_settings.include_officers and p.is_officer and p.deactivated_at is null
         and private.at_event(a.event_id, a.user_id)
       order by a.user_id))
    || private.secure_shuffle(array(
      select a.user_id
        from public.attendance a
        join public.profiles p on p.id = a.user_id
       where a.event_id = p_event_id and not p.is_officer and p.deactivated_at is null
         and private.at_event(a.event_id, a.user_id)
       order by a.user_id));

  if cardinality(v_people) = 0 and exists (select 1 from public.event_roll_calls r where r.event_id = p_event_id) then
    raise exception 'Nobody answered the roll call. Clear it, or mark people here first' using errcode = 'P0001';
  end if;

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
  -- Drawn: members can't switch or leave until an officer unlocks.
  update public.event_team_settings set locked = true, updated_at = now() where event_id = p_event_id;
  return coalesce(v_people[1:v_count], '{}');
end;
$$;

-- Same as 20261223000000, plus who is here.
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
  if private.roll_call_running(p_event_id) then
    raise exception 'A roll call is running. End it first' using errcode = 'P0001';
  end if;

  for v_user in
    select a.user_id
      from public.attendance a
      join public.profiles p on p.id = a.user_id
     where a.event_id = p_event_id
       and p.deactivated_at is null
       and (v_settings.include_officers or not p.is_officer)
       and private.at_event(a.event_id, a.user_id)
       and not exists (select 1 from public.event_team_members m where m.event_id = a.event_id and m.user_id = a.user_id)
     order by a.checked_in_at, a.user_id
  loop
    exit when private.assign_to_smallest_team(p_event_id, v_user) is null;
    v_placed := v_placed || v_user;
  end loop;
  return v_placed;
end;
$$;

-- Same as 20261226000100, plus who is here.
create or replace function private.auto_place(p_event_id uuid, p_user_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_settings public.event_team_settings;
begin
  select * into v_settings from public.event_team_settings where event_id = p_event_id;
  if not found or not v_settings.auto_assign or not private.at_event(p_event_id, p_user_id) then
    return;
  end if;
  if not v_settings.include_officers
     and exists (select 1 from public.profiles p where p.id = p_user_id and p.is_officer) then
    return;
  end if;
  if exists (select 1 from public.event_team_members m where m.event_id = p_event_id and m.user_id = p_user_id) then
    return;
  end if;
  perform private.assign_to_smallest_team(p_event_id, p_user_id);
end;
$$;

-- Same as 20261225000000, plus 'left'.
create or replace function private.team_pick_blocked(p_event_id uuid, p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when e.state <> 'active' or now() >= e.ends_at then 'ended'
    when now() < e.starts_at then 'not_started'
    when p.is_officer and not coalesce(s.include_officers, false) then 'officers_out'
    when private.presence_state(e.id, p.id) = 'left' then 'left'
    when coalesce(s.locked, false) then 'locked'
  end
    from public.events e
    join public.profiles p on p.id = p_user_id
    left join public.event_team_settings s on s.event_id = e.id
   where e.id = p_event_id
$$;

-- Picking a team says you're here (so the next draw keeps you).
create function private.team_pick_marks_here()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.user_id = (select auth.uid()) and exists (select 1 from public.event_roll_calls r where r.event_id = new.event_id) then
    insert into public.event_presence (event_id, user_id, status)
    values (new.event_id, new.user_id, 'here')
    on conflict (event_id, user_id) do update set status = 'here', set_at = now(), left_team_id = null;
  end if;
  return null;
end;
$$;
create trigger event_team_members_pick_marks_here
  after insert or update on public.event_team_members
  for each row execute function private.team_pick_marks_here();

-- Same as 20261223000000, plus who is here.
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
     and private.at_event(a.event_id, a.user_id)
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
               'id', t.id, 'position', t.position, 'name', t.name, 'color', t.color, 'url', t.url, 'host', t.host,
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
-- Raffles skip anyone who left
-------------------------------------------------------------------------------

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
     and not exists (
       select 1 from public.event_presence h
        where h.event_id = a.event_id and h.user_id = a.user_id and h.status = 'left'
     )
$$;

-------------------------------------------------------------------------------
-- Server hosts
-------------------------------------------------------------------------------

-- 1 to 40 characters. Keep in step with SERVER_HOST_MAX in src/lib/game-links.ts.
alter table public.event_game_servers add column host text
  constraint event_game_servers_host_check
  check (host is null or (char_length(host) between 1 and 40 and host = btrim(host) and host !~ '[[:cntrl:]]'));
alter table public.event_teams add column host text
  constraint event_teams_host_check
  check (host is null or (char_length(host) between 1 and 40 and host = btrim(host) and host !~ '[[:cntrl:]]'));

-- A team's link and host together (set_event_team_link() stays for the site deployed before this).
create function public.set_event_team_server(p_team_id uuid, p_url text, p_host text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.set_event_team_link(p_team_id, p_url); -- officers only, checks the link
  update public.event_teams set host = nullif(btrim(coalesce(p_host, '')), '') where id = p_team_id;
end;
$$;

-- Same as 20261228000000, plus the host (with the link: only while the event is live).
drop function public.my_event_teams();
create function public.my_event_teams()
returns table (
  event_id uuid,
  event_title text,
  team_id uuid,
  team_name text,
  team_color text,
  url text,
  teammates text[],
  host text
)
language sql
stable
security definer
set search_path = ''
as $$
  select e.id, e.title, t.id, t.name, t.color,
         case when private.can_read_game_link(e.id) then t.url end,
         case when t.id is not null then coalesce((
           select array_agg(private.raffle_short_name(p.full_name) order by p.full_name, p.id)
             from public.event_team_members o
             join public.profiles p on p.id = o.user_id
            where o.team_id = t.id and o.user_id <> (select auth.uid())
         ), '{}') end,
         case when private.can_read_game_link(e.id) then t.host end
    from public.attendance a
    join public.events e on e.id = a.event_id
    left join public.event_team_members m on m.event_id = a.event_id and m.user_id = a.user_id
    left join public.event_teams t on t.id = m.team_id
   where a.user_id = (select auth.uid())
     and private.is_umich()
     and e.ends_at > now()
     and e.state = 'active'
   order by e.starts_at
$$;

-------------------------------------------------------------------------------
-- Live updates (empty messages, as everywhere)
-------------------------------------------------------------------------------

-- A roll call starting, ending or cleared: rollcall:<event id>, to officers and
-- members checked in. Each answer or mark: presence:<event id>, officers only,
-- so a roomful of answers doesn't make every phone read again.
create function private.broadcast_presence_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event uuid;
begin
  for v_event in select distinct c.event_id from changed c loop
    begin
      perform realtime.send('{}'::jsonb, 'changed', tg_argv[0] || ':' || v_event::text, true); -- never who
    exception when others then
      raise warning 'broadcast_presence_change failed: %', sqlerrm;
    end;
  end loop;
  return null;
end;
$$;
create trigger event_roll_calls_broadcast_insert after insert on public.event_roll_calls
  referencing new table as changed for each statement execute function private.broadcast_presence_change('rollcall');
create trigger event_roll_calls_broadcast_update after update on public.event_roll_calls
  referencing new table as changed for each statement execute function private.broadcast_presence_change('rollcall');
create trigger event_roll_calls_broadcast_delete after delete on public.event_roll_calls
  referencing old table as changed for each statement execute function private.broadcast_presence_change('rollcall');
create trigger event_presence_broadcast_insert after insert on public.event_presence
  referencing new table as changed for each statement execute function private.broadcast_presence_change('presence');
create trigger event_presence_broadcast_update after update on public.event_presence
  referencing new table as changed for each statement execute function private.broadcast_presence_change('presence');
create trigger event_presence_broadcast_delete after delete on public.event_presence
  referencing old table as changed for each statement execute function private.broadcast_presence_change('presence');

create policy "Officers and checked-in members receive roll calls"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and (select realtime.topic()) ~ '^rollcall:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and (
      (select private.is_officer())
      or private.is_checked_in(substring((select realtime.topic()) from 10)::uuid)
    )
  );
create policy "Officers receive presence changes"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and (select realtime.topic()) ~ '^presence:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and (select private.is_officer())
  );

-------------------------------------------------------------------------------
-- Grants
-------------------------------------------------------------------------------

revoke execute on function private.presence_state(uuid, uuid) from public, anon, authenticated;
revoke execute on function private.at_event(uuid, uuid) from public, anon, authenticated;
revoke execute on function private.roll_call_running(uuid) from public, anon, authenticated;
revoke execute on function private.mark_presence(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function private.refuse_left_team_member() from public, anon, authenticated;
revoke execute on function private.clear_presence_on_delete_account() from public, anon, authenticated;
revoke execute on function private.team_pick_marks_here() from public, anon, authenticated;
revoke execute on function private.broadcast_presence_change() from public, anon, authenticated;

revoke execute on function public.my_event_presence() from public, anon;
revoke execute on function public.set_my_presence(uuid, boolean) from public, anon;
revoke execute on function public.event_presence_overview(uuid) from public, anon;
revoke execute on function public.set_event_presence(uuid, uuid, text) from public, anon;
revoke execute on function public.start_roll_call(uuid, integer) from public, anon;
revoke execute on function public.end_roll_call(uuid) from public, anon;
revoke execute on function public.clear_roll_call(uuid) from public, anon;
revoke execute on function public.mark_no_answer_left(uuid) from public, anon;
revoke execute on function public.set_event_team_server(uuid, text, text) from public, anon;
revoke execute on function public.my_event_teams() from public, anon;
grant execute on function public.my_event_presence() to authenticated;
grant execute on function public.set_my_presence(uuid, boolean) to authenticated;
grant execute on function public.event_presence_overview(uuid) to authenticated;
grant execute on function public.set_event_presence(uuid, uuid, text) to authenticated;
grant execute on function public.start_roll_call(uuid, integer) to authenticated;
grant execute on function public.end_roll_call(uuid) to authenticated;
grant execute on function public.clear_roll_call(uuid) to authenticated;
grant execute on function public.mark_no_answer_left(uuid) to authenticated;
grant execute on function public.set_event_team_server(uuid, text, text) to authenticated;
grant execute on function public.my_event_teams() to authenticated;
