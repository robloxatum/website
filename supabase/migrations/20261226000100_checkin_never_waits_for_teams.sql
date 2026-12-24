-- Auto-assign: a check-in never waits for a team change.
--
-- The trigger places the new member only if the event's team lock is free right
-- now. If someone else is being placed, or an officer is reshuffling, it leaves
-- them for public.place_me_on_team(), which the site calls right after a
-- check-in: it waits its turn (up to 2 seconds) with the check-in already saved.
-- Both read the settings after taking the lock, so turning auto-assign off
-- applies at once. Anyone still unplaced is on the officers' newcomers list.

-- Call with the event's team lock held.
create function private.auto_place(p_event_id uuid, p_user_id uuid)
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
  if not found or not v_settings.auto_assign then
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

create or replace function private.auto_assign_team()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s' -- for anything else it could ever wait on
as $$
begin
  begin
    -- The same lock as private.lock_event_teams(), without waiting.
    if pg_try_advisory_xact_lock(hashtextextended('event_teams:' || new.event_id::text, 0)) then
      perform private.auto_place(new.event_id, new.user_id);
    end if;
  exception when others then
    -- Never fails a check-in.
    raise warning 'auto_assign_team failed: %', sqlerrm;
  end;
  return null;
end;
$$;

-- For the member who just checked in (within 10 minutes), if auto-assign is on
-- and they have no team yet. Returns nothing; does nothing otherwise.
create function public.place_me_on_team(p_event_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null or not private.is_umich() or not exists (
    select 1 from public.attendance a
     where a.event_id = p_event_id and a.user_id = v_uid and a.checked_in_at > now() - interval '10 minutes'
  ) then
    raise exception 'Check in to the event first' using errcode = '42501';
  end if;
  -- Usually already placed, or auto-assign is off: no need to wait in line.
  if exists (select 1 from public.event_team_members m where m.event_id = p_event_id and m.user_id = v_uid)
     or not exists (select 1 from public.event_team_settings s where s.event_id = p_event_id and s.auto_assign) then
    return;
  end if;
  perform private.lock_event_teams(p_event_id);
  perform private.auto_place(p_event_id, v_uid);
end;
$$;

revoke execute on function private.auto_place(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.place_me_on_team(uuid) from public, anon;
grant execute on function public.place_me_on_team(uuid) to authenticated;
