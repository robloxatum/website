-- One live channel per phone per event.
--
-- A checked-in phone listened on five channels for its event (game, question,
-- poll, rollcall, team), so 100 phones coming back from a Wi-Fi drop asked to
-- join about 500 at once; the plan allows 100 a second. Now there is one,
-- event:<event id>, and each message's name says what to read again. Messages
-- stay empty. The old channels keep working, for pages opened before this and
-- for officers' screens. "You won!" stays on its own private channel.
--
-- Also: someone placed on a team as they check in no longer tells every phone
-- in the room (100 check-ins in a rush were thousands of messages). Their own
-- phone asks for its team after checking in, and screens that show teams ask
-- again on their own (the projector every 3 seconds, officers' every 15, phones
-- every 20). Team changes by officers are still sent at once.

create policy "Officers and checked-in members receive their event's changes"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    -- CASE, so the id is only read as a uuid once it is one: any other topic is refused, never an error.
    and case
      when (select realtime.topic()) ~ '^event:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then (select private.is_officer()) or private.is_checked_in(substring((select realtime.topic()) from 7)::uuid)
      else false
    end
  );

/* "Read this again", to everyone at the event. p_what: game, question, poll, rollcall or team. Never any details. */
create function private.tell_event(p_event_id uuid, p_what text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform realtime.send('{}'::jsonb, p_what, 'event:' || p_event_id::text, true);
exception when others then
  -- A missed live update must never block the change itself (phones also ask on their own).
  raise warning 'tell_event failed: %', sqlerrm;
end;
$$;
revoke execute on function private.tell_event(uuid, text) from public, anon, authenticated;

-- The functions below also send on the new channel. Besides that:
-- * broadcast_poll_change(): the same condition for telling members, worked out
--   once because both channels need it.
-- * auto_assign_team() and place_me_on_team() set app.placing_on_check_in (this
--   transaction only) around placing someone, and broadcast_team_change() sends
--   nothing while it's on. Who is placed, and where, is as before.

create or replace function private.broadcast_game_link_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform realtime.send(
      '{}'::jsonb,                                                   -- no link, ever
      'changed',
      'game:' || coalesce(new.event_id, old.event_id)::text,
      true                                                           -- private channel
    );
  exception when others then
    -- A missed live update must never block saving the link (clients also poll).
    raise warning 'broadcast_game_link_change failed: %', sqlerrm;
  end;
  perform private.tell_event(coalesce(new.event_id, old.event_id), 'game');
  return null;
end;
$$;

create or replace function private.broadcast_question_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform realtime.send('{}'::jsonb, 'changed', 'question:' || coalesce(new.event_id, old.event_id)::text, true);
    -- Officers' screens list the open question's answers too.
    perform realtime.send('{}'::jsonb, 'changed', 'answers:' || coalesce(new.event_id, old.event_id)::text, true);
  exception when others then
    -- A missed live update must never block asking or closing (clients also poll).
    raise warning 'broadcast_question_change failed: %', sqlerrm;
  end;
  perform private.tell_event(coalesce(new.event_id, old.event_id), 'question');
  return null;
end;
$$;

create or replace function private.broadcast_poll_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event uuid := coalesce(new.event_id, old.event_id);
  -- Members only see open polls: tell them when one opens, closes or goes.
  -- Or when a closed quiz's answer is revealed.
  v_members boolean := coalesce(new.status, '') = 'open' or coalesce(old.status, '') = 'open'
    or (tg_op = 'UPDATE' and new.revealed_at is distinct from old.revealed_at);
begin
  begin
    if v_members then
      perform realtime.send('{}'::jsonb, 'changed', 'poll:' || v_event::text, true);
    end if;
    -- Officers' screens and the projector list every poll.
    perform realtime.send('{}'::jsonb, 'changed', 'poll-results:' || v_event::text, true);
  exception when others then
    -- A missed live update must never block a poll change (clients also poll).
    raise warning 'broadcast_poll_change failed: %', sqlerrm;
  end;
  if v_members then
    perform private.tell_event(v_event, 'poll');
  end if;
  return null;
end;
$$;

create or replace function private.broadcast_presence_change()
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
    -- Roll calls only: answers are for officers.
    if tg_argv[0] = 'rollcall' then
      perform private.tell_event(v_event, 'rollcall');
    end if;
  end loop;
  return null;
end;
$$;

create or replace function private.broadcast_team_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event uuid;
begin
  -- Someone being placed as they check in: see the top.
  if current_setting('app.placing_on_check_in', true) = 'on' then
    return null;
  end if;
  for v_event in select distinct c.event_id from changed c loop
    begin
      perform realtime.send('{}'::jsonb, 'changed', 'team:' || v_event::text, true); -- never names or links
    exception when others then
      -- A missed live update must never block a change (clients also poll).
      raise warning 'broadcast_team_change failed: %', sqlerrm;
    end;
    perform private.tell_event(v_event, 'team');
  end loop;
  return null;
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
      perform set_config('app.placing_on_check_in', 'on', true);
      perform private.auto_place(new.event_id, new.user_id);
    end if;
  exception when others then
    -- Never fails a check-in.
    raise warning 'auto_assign_team failed: %', sqlerrm;
  end;
  perform set_config('app.placing_on_check_in', '', true);
  return null;
end;
$$;

create or replace function public.place_me_on_team(p_event_id uuid)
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
  perform set_config('app.placing_on_check_in', 'on', true);
  perform private.auto_place(p_event_id, v_uid);
  perform set_config('app.placing_on_check_in', '', true);
end;
$$;
