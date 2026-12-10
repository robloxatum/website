-- Tournament teams at events.
--
-- * event_teams: an event's teams (2–16), in order. Default names are colors
--   (Red, Blue, Green, Yellow, Purple, Orange, Pink, Teal, then "Team 9",
--   "Team 10"…), each with its own color. Officers rename them. Each team can
--   have one Roblox private server link (same rule as event_game_servers:
--   https, roblox.com / www.roblox.com only).
-- * event_team_members: who is on which team. One team per member per event.
--   Only members checked in to the event (a row in attendance; taking the
--   check-in away takes them off their team).
-- * event_team_settings: per event: locked (no reshuffles), auto_assign (new
--   check-ins go to the smallest team), include_officers (random assignment
--   includes checked-in officers; off by default).
--
-- WHO SEES WHAT (no grants on any of the three tables; only these functions):
--   officers  everything, through event_teams_overview()
--   members   only their OWN team, through my_event_teams(): its name, color,
--             link (only while the event is live, like the game servers) and
--             their teammates' first names and last initials. Never another
--             team's link or members.
-- * Officer functions: officers only (42501). owner_add_to_team(): the owner
--   only (it marks attendance through owner_add_attendance()).
-- * Random assignment happens here, never in the browser, with the raffle's
--   private.secure_random_below(): everyone eligible and the teams are each
--   put in a secure random order and dealt round-robin, so team sizes differ
--   by at most 1.
-- * Live updates: an EMPTY "changed" broadcast on team:<event id>, once per
--   statement (a reshuffle sends a few, not one per member), to officers and
--   members checked in to that event. Clients re-read through the functions.

-------------------------------------------------------------------------------
-- Tables
-------------------------------------------------------------------------------

create table public.event_team_settings (
  event_id uuid primary key references public.events (id) on delete cascade,
  locked boolean not null default false,
  auto_assign boolean not null default false,
  include_officers boolean not null default false,
  updated_at timestamptz not null default now()
);

create table public.event_teams (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (id) on delete cascade,
  -- 0-based order: team 1 is position 0.
  position smallint not null constraint event_teams_position_check check (position between 0 and 15),
  -- 1–30 characters, no leading/trailing spaces or control characters.
  -- Keep in step with TEAM_NAME_MAX in src/lib/teams.ts.
  name text not null
    constraint event_teams_name_check
    check (char_length(name) between 1 and 30 and name = btrim(name) and name !~ '[[:cntrl:]]'),
  color text not null constraint event_teams_color_check check (color ~ '^#[0-9a-f]{6}$'),
  -- Same rule as event_game_servers.url.
  url text
    constraint event_teams_url_check
    check (url is null or (char_length(url) <= 500 and url ~ '^https://(www\.)?roblox\.com/[^\s"''<>\\]*$')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint event_teams_position_unique unique (event_id, position),
  -- For event_team_members' foreign key (a member's team is at THEIR event).
  constraint event_teams_id_event_unique unique (id, event_id)
);

-- No foreign key to public.profiles (it would add a second path between
-- attendance and profiles and break PostgREST's attendance -> profiles(...)
-- embeds). The member is reached through attendance instead.
create table public.event_team_members (
  event_id uuid not null,
  user_id uuid not null,
  team_id uuid not null,
  assigned_at timestamptz not null default now(),
  primary key (event_id, user_id),
  constraint event_team_members_attendance_fkey
    foreign key (event_id, user_id) references public.attendance (event_id, user_id) on delete cascade,
  constraint event_team_members_team_fkey
    foreign key (team_id, event_id) references public.event_teams (id, event_id) on delete cascade
);

create index event_team_members_team_idx on public.event_team_members (team_id);

alter table public.event_team_settings enable row level security;
alter table public.event_teams enable row level security;
alter table public.event_team_members enable row level security;

-- No grants and no policies: only the functions below touch these tables.
revoke all on public.event_team_settings from anon, authenticated;
revoke all on public.event_teams from anon, authenticated;
revoke all on public.event_team_members from anon, authenticated;

-------------------------------------------------------------------------------
-- Helpers (private)
-------------------------------------------------------------------------------

-- Serializes team changes for one event (two officers, or check-ins arriving
-- during a reshuffle, can't interleave and unbalance the teams).
create or replace function private.lock_event_teams(p_event_id uuid)
returns void
language sql
volatile
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('event_teams:' || p_event_id::text, 0))
$$;

create or replace function private.ensure_team_settings(p_event_id uuid)
returns public.event_team_settings
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.event_team_settings;
begin
  insert into public.event_team_settings (event_id) values (p_event_id) on conflict (event_id) do nothing;
  select * into v_row from public.event_team_settings where event_id = p_event_id;
  return v_row;
end;
$$;

-- The array in a uniformly random order (Fisher–Yates), drawn with
-- private.secure_random_below() (the raffle's unbiased, cryptographically
-- secure random numbers), never random().
create or replace function private.secure_shuffle(p_items uuid[])
returns uuid[]
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_items uuid[] := coalesce(p_items, '{}');
  v_j int;
  v_tmp uuid;
begin
  for v_i in reverse cardinality(v_items)..2 loop
    v_j := 1 + private.secure_random_below(v_i);
    v_tmp := v_items[v_i];
    v_items[v_i] := v_items[v_j];
    v_items[v_j] := v_tmp;
  end loop;
  return v_items;
end;
$$;

-- Puts one checked-in member on the event's smallest team (a tie is broken
-- with private.secure_random_below()). Returns the team, or null if the event
-- has no teams. The caller holds private.lock_event_teams().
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
    select t.id, t.position, (select count(*) from public.event_team_members m where m.team_id = t.id) as n
      from public.event_teams t
     where t.event_id = p_event_id
  )
  select array_agg(id order by position) into v_smallest
    from sizes
   where n = (select min(n) from sizes);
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
-- Officer functions
-------------------------------------------------------------------------------

-- Set how many teams the event has (2–16). New teams get the default name and
-- color for their place; removed teams (from the end) take their members with
-- them (those members are then unassigned). Refused while teams are locked.
create or replace function public.set_event_team_count(p_event_id uuid, p_count integer)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  -- Keep in step with TEAM_PALETTE in src/lib/teams.ts.
  v_names text[] := array['Red', 'Blue', 'Green', 'Yellow', 'Purple', 'Orange', 'Pink', 'Teal'];
  v_colors text[] := array[
    '#ef4444', '#3b82f6', '#22c55e', '#facc15', '#a855f7', '#f97316', '#ec4899', '#14b8a6',
    '#a3e635', '#4f46e5', '#b45309', '#22d3ee', '#d946ef', '#cbd5e1', '#be123c', '#6ee7b7'
  ];
  v_settings public.event_team_settings;
  v_have integer;
begin
  if not private.is_officer() then
    raise exception 'Only officers can set up teams' using errcode = '42501';
  end if;
  if not exists (select 1 from public.events where id = p_event_id) then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  if p_count is null or p_count not between 2 and 16 then
    raise exception 'Choose 2 to 16 teams' using errcode = '22023';
  end if;
  perform private.lock_event_teams(p_event_id);
  v_settings := private.ensure_team_settings(p_event_id);
  if v_settings.locked then
    raise exception 'Teams are locked. Unlock them to change the number of teams' using errcode = 'P0001';
  end if;

  select count(*) into v_have from public.event_teams where event_id = p_event_id;
  if p_count < v_have then
    delete from public.event_teams where event_id = p_event_id and position >= p_count;
  elsif p_count > v_have then
    insert into public.event_teams (event_id, position, name, color)
    select p_event_id, i - 1, coalesce(v_names[i], 'Team ' || i), v_colors[i]
      from generate_series(v_have + 1, p_count) as i;
  end if;
end;
$$;

-- Rename a team (1–30 characters; spaces collapsed). Allowed while locked.
create or replace function public.rename_event_team(p_team_id uuid, p_name text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
begin
  if not private.is_officer() then
    raise exception 'Only officers can rename teams' using errcode = '42501';
  end if;
  if char_length(v_name) not between 1 and 30 or v_name ~ '[[:cntrl:]]' then
    raise exception 'Team names are 1 to 30 characters' using errcode = '22023';
  end if;
  update public.event_teams set name = v_name, updated_at = now() where id = p_team_id;
  if not found then
    raise exception 'Team not found' using errcode = 'P0002';
  end if;
end;
$$;

-- Set or clear (null or empty) a team's private server link. Allowed while locked.
create or replace function public.set_event_team_link(p_team_id uuid, p_url text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_url text := nullif(btrim(coalesce(p_url, '')), '');
begin
  if not private.is_officer() then
    raise exception 'Only officers can set team links' using errcode = '42501';
  end if;
  if v_url is not null
     and not (char_length(v_url) <= 500 and v_url ~ '^https://(www\.)?roblox\.com/[^\s"''<>\\]*$') then
    raise exception 'Only https roblox.com links can be posted' using errcode = '22023';
  end if;
  update public.event_teams set url = v_url, updated_at = now() where id = p_team_id;
  if not found then
    raise exception 'Team not found' using errcode = 'P0002';
  end if;
end;
$$;

-- Locked / auto-assign new check-ins / include officers. Null = unchanged.
create or replace function public.update_event_team_settings(
  p_event_id uuid,
  p_locked boolean default null,
  p_auto_assign boolean default null,
  p_include_officers boolean default null
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can change team settings' using errcode = '42501';
  end if;
  if not exists (select 1 from public.events where id = p_event_id) then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  perform private.lock_event_teams(p_event_id);
  perform private.ensure_team_settings(p_event_id);
  update public.event_team_settings
     set locked = coalesce(p_locked, locked),
         auto_assign = coalesce(p_auto_assign, auto_assign),
         include_officers = coalesce(p_include_officers, include_officers),
         updated_at = now()
   where event_id = p_event_id;
end;
$$;

-- Randomly assign (or reshuffle): clears every team, then deals everyone
-- checked in (officers only if include_officers) into the teams, both in a
-- secure random order, so sizes differ by at most 1.
-- Refused while locked. Returns who was placed.
create or replace function public.shuffle_event_teams(p_event_id uuid)
returns uuid[]
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_settings public.event_team_settings;
  v_teams integer;
  v_people uuid[];
  v_team_ids uuid[];
  v_placed uuid[];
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
  select count(*) into v_teams from public.event_teams where event_id = p_event_id;
  if v_teams < 2 then
    raise exception 'Choose the number of teams first' using errcode = 'P0001';
  end if;

  delete from public.event_team_members where event_id = p_event_id;

  -- Everyone eligible, then the teams, each in a secure random order; person
  -- k goes to team k mod n, so sizes differ by at most 1 and which teams get
  -- the extra person is random too.
  v_people := private.secure_shuffle(array(
    select a.user_id
      from public.attendance a
      join public.profiles p on p.id = a.user_id
     where a.event_id = p_event_id
       and (v_settings.include_officers or not p.is_officer)
     order by a.user_id
  ));
  v_team_ids := private.secure_shuffle(array(
    select t.id from public.event_teams t where t.event_id = p_event_id order by t.position
  ));
  insert into public.event_team_members (event_id, user_id, team_id)
  select p_event_id, v_people[k], v_team_ids[1 + (k - 1) % v_teams]
    from generate_subscripts(v_people, 1) as k;
  v_placed := v_people;
  return v_placed;
end;
$$;

-- Assign newcomers: everyone checked in but not on a team (officers only if
-- include_officers), in check-in order, each to the smallest team at the time.
-- Allowed while locked. Returns who was placed.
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
    perform private.assign_to_smallest_team(p_event_id, v_user);
    v_placed := v_placed || v_user;
  end loop;
  return v_placed;
end;
$$;

-- Move a checked-in member to a team of the same event, or take them off
-- their team (p_team_id null). Allowed while locked.
create or replace function public.move_event_team_member(p_event_id uuid, p_user_id uuid, p_team_id uuid)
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
  insert into public.event_team_members (event_id, user_id, team_id)
  values (p_event_id, p_user_id, p_team_id)
  on conflict (event_id, user_id) do update
     set team_id = excluded.team_id, assigned_at = now()
   where public.event_team_members.team_id is distinct from excluded.team_id;
end;
$$;

-- Owner only: mark someone who isn't checked in as attended (through
-- owner_add_attendance(), so the same rules apply: started events, umich.edu
-- members, shown as "Added manually") and put them on a team, in one step.
-- Returns owner_add_attendance()'s status ('added' or 'already_attended').
create or replace function public.owner_add_to_team(p_event_id uuid, p_user_id uuid, p_team_id uuid)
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
  v_status := public.owner_add_attendance(p_event_id, p_user_id);
  perform private.lock_event_teams(p_event_id);
  insert into public.event_team_members (event_id, user_id, team_id)
  values (p_event_id, p_user_id, p_team_id)
  on conflict (event_id, user_id) do update set team_id = excluded.team_id, assigned_at = now();
  return v_status;
end;
$$;

-- Remove the event's teams entirely (and everyone's place on them). Refused
-- while locked.
create or replace function public.delete_event_teams(p_event_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can remove teams' using errcode = '42501';
  end if;
  perform private.lock_event_teams(p_event_id);
  if exists (select 1 from public.event_team_settings s where s.event_id = p_event_id and s.locked) then
    raise exception 'Teams are locked. Unlock them first' using errcode = 'P0001';
  end if;
  delete from public.event_teams where event_id = p_event_id;
  delete from public.event_team_settings where event_id = p_event_id;
end;
$$;

-- Everything about an event's teams, for officers (the Teams section and the
-- projector): settings, teams in order with their members, and who is checked
-- in but not on a team.
create or replace function public.event_teams_overview(p_event_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can see all teams' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'settings', coalesce(
      (select jsonb_build_object('locked', s.locked, 'auto_assign', s.auto_assign, 'include_officers', s.include_officers)
         from public.event_team_settings s where s.event_id = p_event_id),
      jsonb_build_object('locked', false, 'auto_assign', false, 'include_officers', false)),
    'teams', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', t.id, 'position', t.position, 'name', t.name, 'color', t.color, 'url', t.url,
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
    ), '[]'::jsonb)
  );
end;
$$;

-------------------------------------------------------------------------------
-- Member function
-------------------------------------------------------------------------------

-- The caller's team at each event they're checked in to that hasn't ended
-- (team columns null when they aren't on a team yet). Only their OWN team:
-- its name and color, its link only while the event is live, and their
-- teammates' first names and last initials (not themselves).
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
   order by e.starts_at
$$;

-------------------------------------------------------------------------------
-- Auto-assign new check-ins (when the event's setting is on)
-------------------------------------------------------------------------------

-- NEVER blocks or fails a check-in: the whole body is in an exception block
-- that swallows any error (the member is simply left unassigned, and officers
-- can Assign newcomers), and waiting for the event's team lock (held only for
-- the few milliseconds a team change takes) gives up after 2 seconds. The lock
-- itself keeps concurrent check-ins balanced: each one counts the teams only
-- after the previous one's placement is committed.
create or replace function private.auto_assign_team()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  v_settings public.event_team_settings;
begin
  begin
    select * into v_settings from public.event_team_settings where event_id = new.event_id;
    if not found or not v_settings.auto_assign then
      return null;
    end if;
    if not v_settings.include_officers
       and exists (select 1 from public.profiles p where p.id = new.user_id and p.is_officer) then
      return null;
    end if;
    perform private.lock_event_teams(new.event_id);
    perform private.assign_to_smallest_team(new.event_id, new.user_id);
  exception when others then
    raise warning 'auto_assign_team failed: %', sqlerrm;
  end;
  return null;
end;
$$;

create trigger attendance_auto_assign_team
  after insert on public.attendance
  for each row execute function private.auto_assign_team();

-------------------------------------------------------------------------------
-- Realtime: one EMPTY "changed" broadcast per statement on team:<event id>
-------------------------------------------------------------------------------

-- Statement-level, reading the changed rows from the transition table
-- `changed`, so a reshuffle of 40 members sends one message, not 40.
create or replace function private.broadcast_team_change()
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
      perform realtime.send('{}'::jsonb, 'changed', 'team:' || v_event::text, true); -- never names or links
    exception when others then
      -- A missed live update must never block a change (clients also poll).
      raise warning 'broadcast_team_change failed: %', sqlerrm;
    end;
  end loop;
  return null;
end;
$$;

create trigger event_teams_broadcast_insert after insert on public.event_teams
  referencing new table as changed for each statement execute function private.broadcast_team_change();
create trigger event_teams_broadcast_update after update on public.event_teams
  referencing new table as changed for each statement execute function private.broadcast_team_change();
create trigger event_teams_broadcast_delete after delete on public.event_teams
  referencing old table as changed for each statement execute function private.broadcast_team_change();
create trigger event_team_members_broadcast_insert after insert on public.event_team_members
  referencing new table as changed for each statement execute function private.broadcast_team_change();
create trigger event_team_members_broadcast_update after update on public.event_team_members
  referencing new table as changed for each statement execute function private.broadcast_team_change();
create trigger event_team_members_broadcast_delete after delete on public.event_team_members
  referencing old table as changed for each statement execute function private.broadcast_team_change();
create trigger event_team_settings_broadcast_insert after insert on public.event_team_settings
  referencing new table as changed for each statement execute function private.broadcast_team_change();
create trigger event_team_settings_broadcast_update after update on public.event_team_settings
  referencing new table as changed for each statement execute function private.broadcast_team_change();

-- team:<event id>: officers, and members checked in to that event.
create policy "Officers and checked-in members receive team changes"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and (select realtime.topic()) ~ '^team:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and (
      (select private.is_officer())
      or private.is_checked_in(substring((select realtime.topic()) from 6)::uuid)
    )
  );

-------------------------------------------------------------------------------
-- Grants (Postgres grants EXECUTE to PUBLIC by default)
-------------------------------------------------------------------------------

revoke execute on function private.lock_event_teams(uuid) from public, anon, authenticated;
revoke execute on function private.ensure_team_settings(uuid) from public, anon, authenticated;
revoke execute on function private.secure_shuffle(uuid[]) from public, anon, authenticated;
revoke execute on function private.assign_to_smallest_team(uuid, uuid) from public, anon, authenticated;
revoke execute on function private.auto_assign_team() from public, anon, authenticated;
revoke execute on function private.broadcast_team_change() from public, anon, authenticated;

revoke execute on function public.set_event_team_count(uuid, integer) from public, anon;
revoke execute on function public.rename_event_team(uuid, text) from public, anon;
revoke execute on function public.set_event_team_link(uuid, text) from public, anon;
revoke execute on function public.update_event_team_settings(uuid, boolean, boolean, boolean) from public, anon;
revoke execute on function public.shuffle_event_teams(uuid) from public, anon;
revoke execute on function public.assign_event_team_newcomers(uuid) from public, anon;
revoke execute on function public.move_event_team_member(uuid, uuid, uuid) from public, anon;
revoke execute on function public.owner_add_to_team(uuid, uuid, uuid) from public, anon;
revoke execute on function public.delete_event_teams(uuid) from public, anon;
revoke execute on function public.event_teams_overview(uuid) from public, anon;
revoke execute on function public.my_event_teams() from public, anon;
grant execute on function public.set_event_team_count(uuid, integer) to authenticated;
grant execute on function public.rename_event_team(uuid, text) to authenticated;
grant execute on function public.set_event_team_link(uuid, text) to authenticated;
grant execute on function public.update_event_team_settings(uuid, boolean, boolean, boolean) to authenticated;
grant execute on function public.shuffle_event_teams(uuid) to authenticated;
grant execute on function public.assign_event_team_newcomers(uuid) to authenticated;
grant execute on function public.move_event_team_member(uuid, uuid, uuid) to authenticated;
grant execute on function public.owner_add_to_team(uuid, uuid, uuid) to authenticated;
grant execute on function public.delete_event_teams(uuid) to authenticated;
grant execute on function public.event_teams_overview(uuid) to authenticated;
grant execute on function public.my_event_teams() to authenticated;
