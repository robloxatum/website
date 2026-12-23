-- Members pick their own team.
--
-- A member checked in to a live event can join a team with room, switch, or
-- leave, on the event page (public.join_event_team). Officers assign, move and
-- reshuffle exactly as before; nothing existing changes.
--
-- * Teams with a limit: a full team can't be joined (officers can still go
--   over with "Move anyway?"). Changes take the event's team lock, so two
--   people can't both get the last spot.
-- * Officers follow "Include officers": off, they can't pick a team here. On,
--   they're spread like a random assignment: no second officer on a team while
--   another team with room has fewer.
-- * "Lock teams" also stops members from joining, switching and leaving.
-- * What a member sees of the other teams: name, color, how many people and the
--   limit. Never who is on them, or their server link.
-- * Limit: 20 changes per member per 10 minutes, shared with RSVP changes
--   (private.rsvp_changes, which "Delete account" already clears).

-- Why this member can't pick teams at the event right now; null = they can.
create function private.team_pick_blocked(p_event_id uuid, p_user_id uuid)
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
    when coalesce(s.locked, false) then 'locked'
  end
    from public.events e
    join public.profiles p on p.id = p_user_id
    left join public.event_team_settings s on s.event_id = e.id
   where e.id = p_event_id
$$;

-- Why this member can't join this team; null = they can. Nobody counts
-- themselves, so where they are now never gets in the way.
create function private.team_join_blocked(p_team_id uuid, p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  with teams as (
    select t.id, t.max_size,
           count(m.user_id) as people,
           count(m.user_id) filter (where p.is_officer) as officers
      from public.event_teams t
      left join public.event_team_members m on m.team_id = t.id and m.user_id <> p_user_id
      left join public.profiles p on p.id = m.user_id
     where t.event_id = (select event_id from public.event_teams where id = p_team_id)
     group by t.id, t.max_size
  ), room as (
    select * from teams where max_size is null or people < max_size
  )
  select case
    when not exists (select 1 from room where id = p_team_id) then 'full'
    when (select is_officer from public.profiles where id = p_user_id)
     and (select officers from room where id = p_team_id) > (select min(officers) from room) then 'officer_spread'
  end
$$;

-- The event's teams as a checked-in member may see them, and which they can join.
create function public.event_teams_to_join(p_event_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if not private.is_checked_in(p_event_id) then
    raise exception 'Check in to the event first' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'blocked', private.team_pick_blocked(p_event_id, v_uid),
    'team_id', (select m.team_id from public.event_team_members m where m.event_id = p_event_id and m.user_id = v_uid),
    'teams', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', t.id, 'name', t.name, 'color', t.color, 'max_size', t.max_size,
               'size', (select count(*) from public.event_team_members m where m.team_id = t.id),
               'blocked', private.team_join_blocked(t.id, v_uid))
             order by t.position)
        from public.event_teams t
       where t.event_id = p_event_id
    ), '[]'::jsonb)
  );
end;
$$;

-- Join a team, switch to it, or leave (p_team_id null). Only ever the caller's
-- own place. Refusals say why in the hint.
create function public.join_event_team(p_event_id uuid, p_team_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_why text;
begin
  if not private.is_checked_in(p_event_id) then
    raise exception 'Check in to the event first' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('rsvp_changes:' || v_uid::text, 0));
  delete from private.rsvp_changes where user_id = v_uid and changed_at <= now() - interval '10 minutes';
  if (select count(*) from private.rsvp_changes where user_id = v_uid) >= 20 then
    raise exception 'rate_limited' using errcode = 'P0001', hint = 'rate_limited';
  end if;
  insert into private.rsvp_changes (user_id) values (v_uid);

  perform private.lock_event_teams(p_event_id);
  v_why := private.team_pick_blocked(p_event_id, v_uid); -- read after the lock: an officer may have just locked them
  if v_why is not null then
    raise exception 'Teams can''t be changed right now' using errcode = 'P0001', hint = v_why;
  end if;

  if p_team_id is null then
    delete from public.event_team_members where event_id = p_event_id and user_id = v_uid;
    return;
  end if;
  if not exists (select 1 from public.event_teams where id = p_team_id and event_id = p_event_id) then
    raise exception 'Team not found' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.event_team_members where event_id = p_event_id and user_id = v_uid and team_id = p_team_id) then
    return; -- already on it
  end if;
  v_why := private.team_join_blocked(p_team_id, v_uid);
  if v_why is not null then
    raise exception 'That team can''t be joined' using errcode = 'P0001', hint = v_why;
  end if;
  insert into public.event_team_members (event_id, user_id, team_id)
  values (p_event_id, v_uid, p_team_id)
  on conflict (event_id, user_id) do update set team_id = excluded.team_id, assigned_at = now();
end;
$$;

revoke execute on function private.team_pick_blocked(uuid, uuid) from public, anon, authenticated;
revoke execute on function private.team_join_blocked(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.event_teams_to_join(uuid) from public, anon;
revoke execute on function public.join_event_team(uuid, uuid) from public, anon;
grant execute on function public.event_teams_to_join(uuid) to authenticated;
grant execute on function public.join_event_team(uuid, uuid) to authenticated;
