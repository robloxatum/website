-- 1. A cancelled or archived event has no game links, even if it was cancelled
--    while it was on.
-- 2. A random draw locks the teams, so nobody switches or leaves right after it.
--    An officer unlocks them to reshuffle.
-- 3. Check-in reopened after the event closes by itself an hour later.
--
-- The site deployed before this keeps working.

-------------------------------------------------------------------------------
-- 1. Cancelled or archived: no links, no team card
-------------------------------------------------------------------------------

create or replace function private.can_read_game_link(p_event_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.is_checked_in(p_event_id) and exists (
    select 1 from public.events e
     where e.id = p_event_id and e.state = 'active' and e.starts_at <= now() and now() < e.ends_at
  )
$$;

-- Same as 20261221000000, only for active events.
create or replace function public.my_event_teams()
returns table (
  event_id uuid,
  event_title text,
  team_id uuid,
  team_name text,
  team_color text,
  url text,
  teammates text[]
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
         ), '{}') end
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
-- 2. A draw locks the teams
-------------------------------------------------------------------------------

-- Same as 20261223000000, plus the lock at the end.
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
  -- Drawn: members can't switch or leave until an officer unlocks.
  update public.event_team_settings set locked = true, updated_at = now() where event_id = p_event_id;
  return coalesce(v_people[1:v_count], '{}');
end;
$$;

-------------------------------------------------------------------------------
-- 3. Reopened check-in closes after an hour
-------------------------------------------------------------------------------

alter table public.events add column checkin_reopened_until timestamptz;

create or replace function public.checkin_is_open(e public.events)
returns boolean
language sql
stable
set search_path = ''
as $$
  select e.checkin_open and (now() < e.ends_at or (e.checkin_reopened and coalesce(now() < e.checkin_reopened_until, false)))
$$;

create or replace function public.set_checkin_open(p_event_id uuid, p_open boolean)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_is_open boolean;
begin
  update public.events e
     set checkin_open = p_open,
         checkin_reopened = p_open and now() >= e.ends_at,
         checkin_reopened_until = case when p_open and now() >= e.ends_at then now() + interval '1 hour' end
   where e.id = p_event_id
  returning public.checkin_is_open(e) into v_is_open;

  if not found then
    raise exception 'Event not found or you are not an officer' using errcode = '42501';
  end if;

  return v_is_open;
end;
$$;
