-- Festival mode: a session at a table (Festifall, Winterfest), and how many
-- people signed up from its QR code.
--
-- The big screen's QR code carries the session's label (/join?src=winterfest),
-- like a flyer's. While the session runs, each finished sign-up with that label
-- adds one to it, on top of the week's count for the label. Only the label,
-- start, end and count are kept: not who signed up, or which officer ran it.
--
-- New table and functions only, except count_join_source(), which counts the
-- same as before and then the session too. The site from before this keeps working.
begin;

create table private.tabling_sessions (
  id uuid primary key default gen_random_uuid(),
  -- "unknown" is what sign-ups without a label count as, so it can't be a session's.
  label text not null check (label ~ '^[a-z0-9_-]{1,48}$' and label <> 'unknown'),
  started_at timestamptz not null default now(),
  -- Null while it runs. One nobody ends is over after 12 hours.
  ended_at timestamptz check (ended_at >= started_at),
  joined integer not null default 0 check (joined >= 0)
);
-- One running session per label. Two tables at once need two labels.
create unique index tabling_sessions_running_idx on private.tabling_sessions (label) where ended_at is null;

alter table private.tabling_sessions enable row level security;
revoke all on private.tabling_sessions from public, anon, authenticated, service_role;

-- When a session is over, whether or not someone ended it.
create function private.tabling_end(p_started_at timestamptz, p_ended_at timestamptz)
returns timestamptz
language sql
immutable
set search_path = ''
as $$ select coalesce(p_ended_at, p_started_at + interval '12 hours') $$;

-- A label as the QR code page writes it: lowercase letters, numbers, - and _, 48 at
-- most. Null if nothing is left. (Moved out of count_join_source, unchanged.)
create function private.clean_join_label(p_label text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(btrim(left(regexp_replace(
    regexp_replace(lower(btrim(left(coalesce(p_label, ''), 200))), '[^a-z0-9_-]+', '-', 'g'),
    '-{2,}', '-', 'g'), 48), '-'), '')
$$;

revoke execute on function private.tabling_end(timestamptz, timestamptz), private.clean_join_label(text)
  from public, anon, authenticated;

create or replace function private.count_join_source()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_label text := coalesce(private.clean_join_label(current_setting('app.join_label', true)), 'unknown');
begin
  insert into private.join_sources as s (week, label)
  values (date_trunc('week', now() at time zone 'America/Detroit')::date, v_label)
  on conflict (week, label) do update set joined = s.joined + 1;

  -- The newest session with this label, if it's running. Up to 30 minutes after it
  -- ends still counts: someone who scanned at the table may finish on the way out.
  update private.tabling_sessions
     set joined = joined + 1
   where id = (
     select t.id from private.tabling_sessions t
      where t.label = v_label
        and now() < private.tabling_end(t.started_at, t.ended_at) + interval '30 minutes'
      order by t.started_at desc
      limit 1
   );
  return null;
end;
$$;

-- An officer starts a session. If one with this label is already running (a second
-- tap, or another officer started it), that's the one they get.
create function public.start_tabling(p_label text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_label text := private.clean_join_label(p_label);
  v_id uuid;
begin
  if not private.is_officer() then
    raise exception 'Officers only' using errcode = '42501';
  end if;
  if v_label is null or v_label = 'unknown' then
    raise exception 'bad_label' using errcode = '22023';
  end if;
  -- One that was left running is closed at its 12 hours, so its label is free again.
  update private.tabling_sessions
     set ended_at = private.tabling_end(started_at, null)
   where label = v_label and ended_at is null and private.tabling_end(started_at, null) <= now();

  insert into private.tabling_sessions (label) values (v_label)
  on conflict (label) where ended_at is null do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from private.tabling_sessions where label = v_label and ended_at is null;
  end if;
  return v_id;
end;
$$;

-- An officer ends a session. Again, or one that's already over: nothing changes.
create function public.end_tabling(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Officers only' using errcode = '42501';
  end if;
  update private.tabling_sessions
     set ended_at = least(now(), private.tabling_end(started_at, null))
   where id = p_id and ended_at is null;
end;
$$;

-- For officers' phones: the running sessions with their live count, then the last
-- 50 finished ones. A finished one with 1 or 2 sign-ups only says "few", as on
-- Analytics: its exact count, next to the times, could be matched to a person.
create function public.tabling_sessions()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Officers only' using errcode = '42501';
  end if;
  return (
    with t as (
      select s.id, s.label, s.started_at, s.joined,
             private.tabling_end(s.started_at, s.ended_at) as ends_at,
             private.tabling_end(s.started_at, s.ended_at) > now() as running
        from private.tabling_sessions s
    ), shown as (
      select * from t order by running desc, started_at desc
       limit 50 + (select count(*) from t where running)
    )
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', id, 'label', label, 'started_at', started_at,
        'ended_at', case when not running then ends_at end,
        'joined', case when running or joined = 0 or joined >= 3 then joined end,
        'few', not running and joined between 1 and 2
      ) order by running desc, started_at desc), '[]'::jsonb)
      from shown
  );
end;
$$;

revoke execute on function public.start_tabling(text), public.end_tabling(uuid), public.tabling_sessions() from public, anon;
grant execute on function public.start_tabling(text), public.end_tabling(uuid), public.tabling_sessions() to authenticated;

commit;
