-- The check-in code changes about every minute while a check-in screen is open
-- on the projector. Each replaced code keeps working for 3 more minutes.
--
-- Nothing rotates on its own: a screen asks for the code
-- (public.present_event_code), and a code over a minute old is replaced then.
-- Two screens for one event share the same code.
-- Also: an archived event's code answers like a wrong code.

begin;

alter table public.event_codes add column issued_at timestamptz not null default now();

-- Codes a screen has moved on from, kept for a day.
create table private.past_event_codes (
  code text primary key,
  event_id uuid not null references public.events (id) on delete cascade,
  retired_at timestamptz not null default now()
);
create index past_event_codes_event_idx on private.past_event_codes (event_id);
alter table private.past_event_codes enable row level security;
revoke all on private.past_event_codes from public, anon, authenticated, service_role;

create or replace function private.assign_event_code(p_event_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_code text;
  v_attempt int := 0;
begin
  loop
    v_attempt := v_attempt + 1;
    v_code := private.random_event_code();
    -- Not a code another screen showed in the last day.
    continue when exists (select 1 from private.past_event_codes c where c.code = v_code);
    begin
      insert into public.event_codes (event_id, code)
      values (p_event_id, v_code)
      on conflict (event_id) do update set code = excluded.code, issued_at = now();
      return v_code;
    exception when unique_violation then
      if v_attempt >= 20 then
        raise;
      end if;
    end;
  end loop;
end;
$$;

-- "New code" (a leaked code).
create or replace function public.regenerate_event_code(p_event_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can change event codes' using errcode = '42501';
  end if;
  if not exists (select 1 from public.events where id = p_event_id) then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  -- The old code stops at once: no grace period, and none for the ones before it.
  delete from private.past_event_codes where event_id = p_event_id;
  return private.assign_event_code(p_event_id);
end;
$$;

create function public.present_event_code(p_event_id uuid)
returns table (code text, seconds_left int)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_every constant interval := interval '1 minute';
  v_code text;
  v_issued_at timestamptz;
  v_open boolean;
begin
  if not private.is_officer() then
    raise exception 'Only officers can show event codes' using errcode = '42501';
  end if;
  -- Locked, so two screens can't both replace it.
  select c.code, c.issued_at into v_code, v_issued_at
    from public.event_codes c where c.event_id = p_event_id for update;
  if not found then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  select public.checkin_is_open(e) into v_open from public.events e where e.id = p_event_id;

  if v_open and v_issued_at <= now() - c_every then
    delete from private.past_event_codes p where p.retired_at <= now() - interval '1 day';
    insert into private.past_event_codes (code, event_id) values (v_code, p_event_id)
    on conflict on constraint past_event_codes_pkey do update set event_id = excluded.event_id, retired_at = now();
    v_code := private.assign_event_code(p_event_id);
    v_issued_at := now();
  end if;
  return query select v_code, greatest(0, ceil(extract(epoch from v_issued_at + c_every - now())))::int;
end;
$$;
revoke execute on function public.present_event_code(uuid) from public, anon;
grant execute on function public.present_event_code(uuid) to authenticated;

create or replace function public.check_in(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_max_failures constant int := 10;
  c_window constant interval := interval '10 minutes';
  v_uid uuid := auth.uid();
  v_code text := upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'));
  v_event public.events%rowtype;
  v_retired_at timestamptz;
  v_failures int;
  v_public jsonb;
begin
  if v_uid is null then
    return jsonb_build_object('status', 'not_signed_in', 'event_title', null, 'event', null);
  end if;
  if not private.is_umich() then
    return jsonb_build_object('status', 'not_umich', 'event_title', null, 'event', null);
  end if;
  if not exists (select 1 from public.profiles where id = v_uid) then
    return jsonb_build_object('status', 'no_profile', 'event_title', null, 'event', null);
  end if;

  -- One attempt at a time per member: a parallel burst waits here, and each
  -- attempt then sees the failures recorded before it (READ COMMITTED takes
  -- a fresh snapshot per statement), so none can slip past the limit.
  perform pg_advisory_xact_lock(hashtextextended('check_in:' || v_uid::text, 0));

  -- Rate limit wrong codes per user.
  delete from private.checkin_failures
   where user_id = v_uid and attempted_at < now() - interval '1 day';
  select count(*) into v_failures
    from private.checkin_failures
   where user_id = v_uid and attempted_at > now() - c_window;
  if v_failures >= c_max_failures then
    return jsonb_build_object('status', 'rate_limited', 'event_title', null, 'event', null);
  end if;

  if v_code ~ '^[A-HJ-NP-Z]{5}$' then
    select e.* into v_event
      from public.event_codes c
      join public.events e on e.id = c.event_id
     where c.code = v_code;
    if v_event.id is null then
      select e.* into v_event
        from private.past_event_codes c
        join public.events e on e.id = c.event_id
       where c.code = v_code and c.retired_at > now() - interval '1 day';
      if v_event.id is not null then
        select c.retired_at into v_retired_at from private.past_event_codes c where c.code = v_code;
      end if;
    end if;
  end if;

  -- An archived event is hidden, so its code says nothing.
  if v_event.id is null or v_event.state = 'archived' then
    insert into private.checkin_failures (user_id) values (v_uid);
    return jsonb_build_object('status', 'invalid_code', 'event_title', null, 'event', null);
  end if;

  -- Only fields that are already public on /events.
  v_public := jsonb_build_object(
    'id', v_event.id,
    'title', v_event.title,
    'starts_at', v_event.starts_at,
    'ends_at', v_event.ends_at,
    'location', v_event.location,
    'category', v_event.category
  );

  if exists (
    select 1 from public.attendance a
     where a.event_id = v_event.id and a.user_id = v_uid
  ) then
    return jsonb_build_object('status', 'already_checked_in', 'event_title', v_event.title, 'event', v_public);
  end if;

  if not public.checkin_is_open(v_event) then
    return jsonb_build_object('status', 'closed', 'event_title', v_event.title, 'event', v_public);
  end if;

  -- A code the screen has moved on from: good for 3 more minutes.
  if v_retired_at <= now() - interval '3 minutes' then
    return jsonb_build_object('status', 'code_changed', 'event_title', v_event.title, 'event', v_public);
  end if;

  insert into public.attendance (event_id, user_id)
  values (v_event.id, v_uid)
  on conflict (event_id, user_id) do nothing;

  if not found then -- lost a race with a double tap
    return jsonb_build_object('status', 'already_checked_in', 'event_title', v_event.title, 'event', v_public);
  end if;

  return jsonb_build_object('status', 'ok', 'event_title', v_event.title, 'event', v_public);
end;
$$;

commit;
