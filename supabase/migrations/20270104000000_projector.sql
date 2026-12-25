-- One projector per event. An officer opens the projector window once (or
-- pairs a screen that nobody is signed in on) and it follows what officers
-- pick from their own laptop or phone. The last pick wins.
--
-- * public.event_projector: one row per event, what the projector shows.
--   Officers read it; every change goes through the functions below.
-- * private.projector_screens: screens linked by a pairing code. Not reachable
--   through the API at all. Only a hash of a screen's key is kept.
-- * private.projector_payload(): everything a projector may show, already cut
--   to what the room may see. No full names, uniqnames or ids of people, no
--   hidden results, no answers an officer hasn't shown, no game links, and a
--   quiz's right answer only once it's revealed. The officers' window and
--   paired screens both read exactly this.
--
-- New tables and functions only, except present_event_code(), which does the
-- same as before through a shared helper. The site from before this keeps working.

create table public.event_projector (
  event_id uuid primary key references public.events (id) on delete cascade,
  view text not null default 'idle' check (view in ('idle', 'poll', 'question', 'raffle', 'teams', 'roll_call')),
  -- The poll, question or wheel on screen. No foreign key: one that's deleted falls back to the idle view.
  item_id uuid,
  show_results boolean not null default false,
  word_cloud boolean not null default false,
  hide_count boolean not null default false,
  epic boolean not null default false,
  -- The raffle spin on screen: { draw_id, names, index, epic }, with who was on the wheel at the time.
  spin jsonb,
  spun_at timestamptz,
  -- auth.users, not profiles: a second link to profiles would break the app's joins.
  set_by uuid references auth.users (id) on delete set null,
  set_at timestamptz not null default now(),
  -- When a signed-in projector window last asked.
  window_seen_at timestamptz,
  check ((item_id is not null) = (view in ('poll', 'question', 'raffle')))
);
create index event_projector_set_by_idx on public.event_projector (set_by);

alter table public.event_projector enable row level security;
revoke all on public.event_projector from public, anon, authenticated;
grant select on public.event_projector to authenticated;
create policy "Officers see what the projector shows" on public.event_projector
  for select to authenticated using ((select private.is_officer()));

create table private.projector_screens (
  id uuid primary key default gen_random_uuid(),
  token_hash bytea not null unique,
  -- Until it's paired: the code on screen, and when that stops working.
  code text unique,
  code_expires_at timestamptz,
  event_id uuid references public.events (id) on delete cascade,
  paired_by uuid references auth.users (id) on delete set null,
  paired_at timestamptz,
  seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check ((event_id is null) = (code is not null and code_expires_at is not null))
);
create index projector_screens_event_id_idx on private.projector_screens (event_id);
create index projector_screens_paired_by_idx on private.projector_screens (paired_by);
alter table private.projector_screens enable row level security;
revoke all on private.projector_screens from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The check-in code on a projector: as before, replaced once it's a minute
-- old while check-in is open. Shared by officers' screens and paired ones.
-- ---------------------------------------------------------------------------
create function private.current_event_code(p_event_id uuid)
returns table (code text, seconds_left integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_every constant interval := interval '1 minute';
  v_code text;
  v_issued_at timestamptz;
  v_open boolean;
begin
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
revoke execute on function private.current_event_code(uuid) from public, anon, authenticated;

create or replace function public.present_event_code(p_event_id uuid)
returns table (code text, seconds_left integer)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can show event codes' using errcode = '42501';
  end if;
  return query select c.code, c.seconds_left from private.current_event_code(p_event_id) c;
end;
$$;

-- ---------------------------------------------------------------------------
-- What the room sees.
-- ---------------------------------------------------------------------------
create function private.projector_payload(p_event_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.events;
  p public.event_projector;
  v_code record;
  v_open boolean;
  v_view text;
  v_data jsonb;
begin
  select * into v_event from public.events e where e.id = p_event_id;
  if not found then
    return null;
  end if;
  select * into p from public.event_projector x where x.event_id = p_event_id;
  v_view := coalesce(p.view, 'idle');
  v_open := v_event.state = 'active' and public.checkin_is_open(v_event);
  if v_open then
    select c.code, c.seconds_left into v_code from private.current_event_code(p_event_id) c;
  end if;

  if v_event.state <> 'active' then
    v_view := 'idle';
  elsif v_view = 'poll' then
    select jsonb_build_object(
             'id', q.id, 'question', q.question, 'kind', q.kind, 'status', q.status,
             'live_results', q.live_results, 'revealed', q.revealed_at is not null,
             'options', (select jsonb_agg(jsonb_build_object('position', o.position, 'text', o.text) order by o.position)
                           from public.event_poll_options o where o.poll_id = q.id),
             'results', case when p.show_results and q.status <> 'draft' then (
               select jsonb_agg(jsonb_build_object(
                        'position', o.position, 'text', o.text, 'voters', n.voters,
                        -- The same rule as event_poll_results(): counts from 5 voters up, once they may be seen.
                        'votes', case when (q.live_results or q.status = 'closed' or q.revealed_at is not null) and n.voters >= 5
                                      then coalesce((select c.votes from private.poll_counts c where c.option_id = o.id), 0) end,
                        'is_correct', q.revealed_at is not null and q.correct_position is not null and o.position = q.correct_position)
                      order by o.position)
                 from public.event_poll_options o
                 cross join lateral (select count(*)::int as voters from public.poll_voters r where r.poll_id = q.id) n
                where o.poll_id = q.id) end)
      into v_data
      from public.event_polls q where q.id = p.item_id and q.event_id = p_event_id;
  elsif v_view = 'question' then
    select jsonb_build_object(
             'id', q.id, 'text', q.text, 'is_open', q.is_open, 'word_cloud', p.word_cloud,
             -- Only answers an officer tapped Show; never who wrote them.
             'answers', case when p.show_results then coalesce((
               select jsonb_agg(jsonb_build_object('id', a.id, 'text', a.text) order by a.created_at desc, a.id)
                 from public.question_answers a
                where a.question_id = q.id and a.shown and not a.hidden), '[]'::jsonb) end)
      into v_data
      from public.event_questions q where q.id = p.item_id and q.event_id = p_event_id;
  elsif v_view = 'raffle' then
    select jsonb_build_object(
             'id', w.id, 'name', w.name,
             'names', coalesce((select jsonb_agg(r.name order by r.name, r.user_id) from private.raffle_pool(w.id) r), '[]'::jsonb),
             -- Once a winner is marked "not here", they leave the screen too.
             'spin', case when p.spin is not null and exists (
                       select 1 from public.raffle_draws d where d.id = (p.spin ->> 'draw_id')::uuid and d.status = 'won')
                     then p.spin || jsonb_build_object('age_ms', floor(extract(epoch from clock_timestamp() - p.spun_at) * 1000)) end)
      into v_data
      from public.raffle_wheels w where w.id = p.item_id and w.event_id = p_event_id;
  elsif v_view = 'teams' then
    select jsonb_agg(jsonb_build_object(
             'position', t.position, 'name', t.name, 'color', t.color, 'max_size', t.max_size,
             'members', coalesce((
               select jsonb_agg(private.raffle_short_name(f.full_name) order by f.full_name, f.id)
                 from public.event_team_members m join public.profiles f on f.id = m.user_id
                where m.team_id = t.id), '[]'::jsonb)) order by t.position)
      into v_data
      from public.event_teams t where t.event_id = p_event_id;
  elsif v_view = 'roll_call' then
    select jsonb_build_object(
             'running', now() < r.ends_at,
             'ends_in', greatest(ceil(extract(epoch from r.ends_at - now()))::integer, 0),
             'answered', (select count(*) from public.attendance a join public.profiles f on f.id = a.user_id
                           where a.event_id = p_event_id and f.deactivated_at is null
                             and private.presence_state(a.event_id, a.user_id) = 'here'))
      into v_data
      from public.event_roll_calls r where r.event_id = p_event_id;
  end if;
  -- Deleted, or nothing to show: the check-in screen, never an empty one.
  if v_data is null then
    v_view := 'idle';
  end if;

  return jsonb_build_object(
    'view', v_view,
    'data', v_data,
    'title', v_event.title,
    'state', v_event.state,
    'started', now() >= v_event.starts_at,
    'over', now() >= v_event.ends_at,
    'checkin_open', v_open,
    'code', case when v_open then v_code.code end,
    'capacity', v_event.capacity,
    'count', case when not coalesce(p.hide_count, false)
                  then (select count(*) from public.attendance a where a.event_id = p_event_id) end);
end;
$$;
revoke execute on function private.projector_payload(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Officers.
-- ---------------------------------------------------------------------------
create function public.projector_view(p_event_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can open the projector' using errcode = '42501';
  end if;
  if not exists (select 1 from public.events e where e.id = p_event_id) then
    return null;
  end if;
  insert into public.event_projector (event_id, window_seen_at) values (p_event_id, now())
  on conflict (event_id) do update set window_seen_at = now()
    where event_projector.window_seen_at is null or event_projector.window_seen_at < now() - interval '4 seconds';
  return private.projector_payload(p_event_id);
end;
$$;

create function public.set_projector(
  p_event_id uuid,
  p_view text,
  p_item_id uuid default null,
  p_show_results boolean default false,
  p_word_cloud boolean default false,
  p_epic boolean default false
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ok boolean;
begin
  if not private.is_officer() then
    raise exception 'Only officers can control the projector' using errcode = '42501';
  end if;
  if not exists (select 1 from public.events e where e.id = p_event_id and e.state = 'active') then
    raise exception 'This event is cancelled or archived' using errcode = 'P0001';
  end if;
  v_ok := case p_view
    when 'poll' then exists (select 1 from public.event_polls q where q.id = p_item_id and q.event_id = p_event_id)
    when 'question' then exists (select 1 from public.event_questions q where q.id = p_item_id and q.event_id = p_event_id)
    when 'raffle' then exists (select 1 from public.raffle_wheels w where w.id = p_item_id and w.event_id = p_event_id)
    when 'teams' then exists (select 1 from public.event_teams t where t.event_id = p_event_id)
    when 'roll_call' then exists (select 1 from public.event_roll_calls r where r.event_id = p_event_id)
    when 'idle' then true
    else false
  end;
  if not v_ok then
    raise exception 'There is nothing to show for that any more' using errcode = 'P0002';
  end if;
  insert into public.event_projector as x (event_id, view, item_id, show_results, word_cloud, epic, set_by, set_at)
  values (p_event_id, p_view, case when p_view in ('poll', 'question', 'raffle') then p_item_id end,
          coalesce(p_show_results, false), coalesce(p_word_cloud, false), coalesce(p_epic, false), (select auth.uid()), now())
  on conflict (event_id) do update set
    view = excluded.view, item_id = excluded.item_id, show_results = excluded.show_results,
    word_cloud = excluded.word_cloud, epic = excluded.epic, set_by = excluded.set_by, set_at = now(),
    -- A spin stays only while its own wheel does.
    spin = case when x.item_id is not distinct from excluded.item_id then x.spin end,
    spun_at = case when x.item_id is not distinct from excluded.item_id then x.spun_at end;
end;
$$;

create function public.set_projector_count(p_event_id uuid, p_hide boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can control the projector' using errcode = '42501';
  end if;
  if not exists (select 1 from public.events e where e.id = p_event_id) then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  insert into public.event_projector (event_id, hide_count) values (p_event_id, coalesce(p_hide, false))
  on conflict (event_id) do update set hide_count = excluded.hide_count;
end;
$$;

/* Spins the wheel that's on the projector: the usual draw (the database picks), kept with who was on the wheel. */
create function public.spin_projector_wheel(p_event_id uuid, p_wheel_id uuid)
returns table (draw_id uuid, name text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_draw record;
  v_names jsonb;
  v_index integer;
begin
  if not private.is_officer() then
    raise exception 'Only officers can run raffles' using errcode = '42501';
  end if;
  -- One at a time: two officers pressing Spin together get one winner between them.
  perform 1 from public.event_projector x
    where x.event_id = p_event_id and x.view = 'raffle' and x.item_id = p_wheel_id for update;
  if not found then
    raise exception 'Show this wheel on the projector first' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.event_projector x where x.event_id = p_event_id and x.spun_at > clock_timestamp() - case when x.epic then interval '14 seconds' else interval '8 seconds' end) then
    raise exception 'The wheel is already spinning' using errcode = 'P0001';
  end if;
  select s.draw_id, s.user_id, s.name into v_draw from public.spin_raffle_wheel(p_wheel_id) s;
  if v_draw.draw_id is null then
    raise exception 'Nobody is on the wheel' using errcode = 'P0001';
  end if;
  -- The winner has just left the pool: put them back for this spin.
  with people as (
    select r.user_id, r.name from private.raffle_pool(p_wheel_id) r
    union select v_draw.user_id, v_draw.name
  ), numbered as (
    select n.user_id, n.name, (row_number() over (order by n.name, n.user_id) - 1)::int as i from people n
  )
  select jsonb_agg(n.name order by n.i), min(n.i) filter (where n.user_id = v_draw.user_id) into v_names, v_index from numbered n;
  update public.event_projector x
     set spin = jsonb_build_object('draw_id', v_draw.draw_id, 'names', v_names, 'index', v_index, 'epic', x.epic),
         spun_at = clock_timestamp()
   where x.event_id = p_event_id;
  return query select v_draw.draw_id, v_draw.name;
end;
$$;

/* For officers' screens: what's on, who set it, is a projector open, and which screens are paired. */
create function public.projector_status(p_event_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can control the projector' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'projector', (select jsonb_build_object(
        'view', x.view, 'item_id', x.item_id, 'show_results', x.show_results, 'word_cloud', x.word_cloud,
        'hide_count', x.hide_count, 'epic', x.epic, 'set_by', x.set_by,
        'set_by_name', (select f.full_name from public.profiles f where f.id = x.set_by),
        -- The last spin's winner, while they still are one ("not here" takes them off).
        'draw_id', (select d.id from public.raffle_draws d where d.id = (x.spin ->> 'draw_id')::uuid and d.status = 'won'),
        'draw_name', (select private.raffle_short_name(f.full_name) from public.raffle_draws d join public.profiles f on f.id = d.winner_user_id
                       where d.id = (x.spin ->> 'draw_id')::uuid and d.status = 'won'),
        'spin_epic', (x.spin ->> 'epic')::boolean,
        'spin_age_ms', floor(extract(epoch from clock_timestamp() - x.spun_at) * 1000),
        'window_open', coalesce(x.window_seen_at > now() - interval '15 seconds', false))
      from public.event_projector x where x.event_id = p_event_id),
    'screens', coalesce((select jsonb_agg(jsonb_build_object(
        'id', s.id, 'paired_at', s.paired_at, 'on', s.seen_at > now() - interval '15 seconds',
        'paired_by_name', (select f.full_name from public.profiles f where f.id = s.paired_by)) order by s.paired_at, s.id)
      from private.projector_screens s join public.events e on e.id = s.event_id
     where s.event_id = p_event_id and e.state = 'active' and now() < e.ends_at), '[]'::jsonb));
end;
$$;

create function public.pair_projector_screen(p_event_id uuid, p_code text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not private.is_officer() then
    raise exception 'Only officers can pair a screen' using errcode = '42501';
  end if;
  if not exists (select 1 from public.events e where e.id = p_event_id and e.state = 'active' and now() < e.ends_at) then
    raise exception 'This event is over, so a screen can''t be paired with it' using errcode = 'P0001';
  end if;
  if (select count(*) from private.projector_screens s where s.event_id = p_event_id) >= 10 then
    raise exception 'Up to 10 screens per event. Unpair one first' using errcode = 'P0001';
  end if;
  -- The code goes as it's used, so it works once.
  update private.projector_screens s
     set event_id = p_event_id, code = null, code_expires_at = null, paired_by = (select auth.uid()), paired_at = now()
   where s.code = upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z]', '', 'g')) and s.event_id is null and now() < s.code_expires_at
  returning s.id into v_id;
  if v_id is null then
    raise exception 'That code doesn''t match a screen. Check the projector for the code it shows now' using errcode = 'P0002';
  end if;
  return v_id;
end;
$$;

create function public.unpair_projector_screen(p_event_id uuid, p_screen_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can unpair a screen' using errcode = '42501';
  end if;
  delete from private.projector_screens s where s.id = p_screen_id and s.event_id = p_event_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- A screen nobody is signed in on. It holds one random key and can do two
-- things with it: get a pairing code, and read the view of the event an
-- officer paired it with. Nothing it sends changes what's shown.
-- ---------------------------------------------------------------------------
create function public.start_projector_screen(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ'; -- 24 letters, as in event codes
  v_code text;
  v_byte int;
  v_screen uuid;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'Bad screen key' using errcode = '22023';
  end if;
  delete from private.projector_screens s
   where (s.event_id is null and s.code_expires_at < now())
      or exists (select 1 from public.events e where e.id = s.event_id and (e.state <> 'active' or now() >= e.ends_at));
  if (select count(*) from private.projector_screens s where s.event_id is null) >= 500 then
    raise exception 'Too many screens are waiting to be paired' using errcode = 'P0001';
  end if;
  loop
    v_code := '';
    while char_length(v_code) < 6 loop
      v_byte := get_byte(extensions.gen_random_bytes(1), 0);
      if v_byte < 240 then
        v_code := v_code || substr(c_alphabet, (v_byte % 24) + 1, 1);
      end if;
    end loop;
    begin
      insert into private.projector_screens as s (token_hash, code, code_expires_at)
      values (extensions.digest(p_token, 'sha256'), v_code, now() + interval '10 minutes')
      -- The same screen asking again: a new code, unless it's paired.
      on conflict (token_hash) do update set code = excluded.code, code_expires_at = excluded.code_expires_at, seen_at = now()
        where s.event_id is null
      returning s.id into v_screen;
      exit;
    exception when unique_violation then
      null; -- another screen has this code: pick again
    end;
  end loop;
  return public.projector_screen_view(p_token);
end;
$$;

create function public.projector_screen_view(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  s private.projector_screens;
  v_event public.events;
begin
  select * into s from private.projector_screens x where x.token_hash = extensions.digest(coalesce(p_token, ''), 'sha256');
  if not found then
    return jsonb_build_object('status', 'gone');
  end if;
  if s.event_id is null then
    if s.code_expires_at <= now() then
      return jsonb_build_object('status', 'gone');
    end if;
    return jsonb_build_object('status', 'waiting', 'channel', s.id, 'code', s.code,
                              'ends_in', ceil(extract(epoch from s.code_expires_at - now()))::int);
  end if;
  select * into v_event from public.events e where e.id = s.event_id;
  if v_event.state <> 'active' or now() >= v_event.ends_at then
    delete from private.projector_screens x where x.id = s.id;
    return jsonb_build_object('status', 'ended');
  end if;
  update private.projector_screens x set seen_at = now() where x.id = s.id and x.seen_at < now() - interval '4 seconds';
  return jsonb_build_object('status', 'paired', 'channel', s.id, 'payload', private.projector_payload(s.event_id));
end;
$$;

revoke execute on function
  public.projector_view(uuid),
  public.set_projector(uuid, text, uuid, boolean, boolean, boolean),
  public.set_projector_count(uuid, boolean),
  public.spin_projector_wheel(uuid, uuid),
  public.projector_status(uuid),
  public.pair_projector_screen(uuid, text),
  public.unpair_projector_screen(uuid, uuid),
  public.start_projector_screen(text),
  public.projector_screen_view(text)
from public, anon, authenticated;
grant execute on function
  public.projector_view(uuid),
  public.set_projector(uuid, text, uuid, boolean, boolean, boolean),
  public.set_projector_count(uuid, boolean),
  public.spin_projector_wheel(uuid, uuid),
  public.projector_status(uuid),
  public.pair_projector_screen(uuid, text),
  public.unpair_projector_screen(uuid, uuid)
to authenticated;
grant execute on function public.start_projector_screen(text), public.projector_screen_view(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- "Something changed": empty messages, then each screen reads again.
-- ---------------------------------------------------------------------------
create function private.broadcast_projector_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_screen uuid;
begin
  begin
    perform realtime.send('{}'::jsonb, 'changed', 'projector:' || new.event_id::text, true);
    for v_screen in select s.id from private.projector_screens s where s.event_id = new.event_id loop
      perform realtime.send('{}'::jsonb, 'changed', 'screen:' || v_screen::text, true);
    end loop;
  exception when others then
    -- Screens also ask every few seconds: a missed message must never block a change.
    raise warning 'broadcast_projector_change failed: %', sqlerrm;
  end;
  return null;
end;
$$;

create function private.broadcast_screen_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event uuid := coalesce(new.event_id, old.event_id);
begin
  if v_event is null then
    return null; -- a screen that was never paired
  end if;
  begin
    perform realtime.send('{}'::jsonb, 'changed', 'screen:' || coalesce(new.id, old.id)::text, true);
    perform realtime.send('{}'::jsonb, 'changed', 'projector:' || v_event::text, true);
  exception when others then
    raise warning 'broadcast_screen_change failed: %', sqlerrm;
  end;
  return null;
end;
$$;
revoke execute on function private.broadcast_projector_change(), private.broadcast_screen_change() from public, anon, authenticated;

-- Not for window_seen_at: that's written every few seconds.
create trigger event_projector_broadcast
  after insert or update of view, item_id, show_results, word_cloud, hide_count, epic, spin, set_at on public.event_projector
  for each row execute function private.broadcast_projector_change();
create trigger projector_screens_broadcast
  after update of event_id or delete on private.projector_screens
  for each row execute function private.broadcast_screen_change();

create policy "Officers receive projector changes" on realtime.messages
  for select to authenticated
  using (
    extension = 'broadcast'
    and (select realtime.topic()) ~ '^projector:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and (select private.is_officer())
  );
-- The messages are empty, and a screen's id is random and known only to it.
create policy "Paired screens receive their own changes" on realtime.messages
  for select to anon, authenticated
  using (
    extension = 'broadcast'
    and (select realtime.topic()) ~ '^screen:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  );
