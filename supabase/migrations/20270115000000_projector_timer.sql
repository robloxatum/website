-- A countdown on the projector, run from the remote: start, pause, a minute
-- more, stop. It fills the screen, or sits in a corner while something else shows.
--
-- * public.event_projector gets four columns, for the timer only. Officers
--   already read this table; changes still go only through functions.
-- * control_projector_timer(): officers only. The database keeps the time, so
--   every screen counts down to the same moment.
-- * projector_payload(), projector_status() and set_projector() are the same as
--   before plus the timer. The site from before this keeps working: it ignores the timer.

alter table public.event_projector
  -- Running: when it reaches zero. Paused: how much is left. Neither: no timer.
  add column timer_ends_at timestamptz,
  add column timer_left_ms integer check (timer_left_ms between 1 and 10800000),
  add column timer_big boolean not null default true,
  add column timer_muted boolean not null default false,
  add constraint event_projector_timer_check check (timer_ends_at is null or timer_left_ms is null);

/* The timer as a screen needs it, or null. It leaves the screen by itself a minute after zero. */
create function private.projector_timer(p public.event_projector)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select case when p.timer_left_ms is not null or p.timer_ends_at > clock_timestamp() - interval '1 minute' then
    jsonb_build_object(
      'running', p.timer_left_ms is null,
      -- Below zero once it's over.
      'left_ms', coalesce(p.timer_left_ms, floor(extract(epoch from p.timer_ends_at - clock_timestamp()) * 1000)::integer),
      'big', p.timer_big,
      'muted', p.timer_muted) end;
$$;
revoke execute on function private.projector_timer(public.event_projector) from public, anon, authenticated;

create function public.control_projector_timer(p_event_id uuid, p_action text, p_seconds integer default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_max constant interval := interval '3 hours';
  x public.event_projector;
  v_now timestamptz;
begin
  if not private.is_officer() then
    raise exception 'Only officers can control the projector' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('start', 'pause', 'resume', 'add', 'stop', 'big', 'corner', 'mute', 'unmute') then
    raise exception 'Unknown timer action' using errcode = '22023';
  end if;
  if not exists (select 1 from public.events e where e.id = p_event_id and e.state = 'active') then
    raise exception 'This event is cancelled or archived' using errcode = 'P0001';
  end if;
  if p_action = 'start' and (p_seconds is null or p_seconds not between 5 and 10800) then
    raise exception 'Pick a time from 5 seconds to 3 hours' using errcode = '22023';
  end if;
  insert into public.event_projector (event_id) values (p_event_id) on conflict (event_id) do nothing;
  -- Locked, so two officers' taps happen one after the other.
  select * into x from public.event_projector e where e.event_id = p_event_id for update;
  v_now := clock_timestamp();

  if p_action = 'start' then
    -- Over the check-in screen it fills the screen; over anything else it starts in the corner.
    update public.event_projector e
       set timer_ends_at = v_now + make_interval(secs => p_seconds), timer_left_ms = null, timer_big = (x.view = 'idle')
     where e.event_id = p_event_id;
  elsif p_action = 'stop' then
    update public.event_projector e set timer_ends_at = null, timer_left_ms = null where e.event_id = p_event_id;
  elsif p_action in ('mute', 'unmute') then
    update public.event_projector e set timer_muted = (p_action = 'mute') where e.event_id = p_event_id;
  elsif private.projector_timer(x) is null then
    raise exception 'The timer has already stopped' using errcode = 'P0001';
  elsif p_action in ('big', 'corner') then
    update public.event_projector e set timer_big = (p_action = 'big') where e.event_id = p_event_id;
  elsif p_action = 'pause' and x.timer_ends_at > v_now then
    update public.event_projector e
       set timer_left_ms = greatest(1, floor(extract(epoch from x.timer_ends_at - v_now) * 1000)::integer), timer_ends_at = null
     where e.event_id = p_event_id;
  elsif p_action = 'resume' and x.timer_left_ms is not null then
    update public.event_projector e
       set timer_ends_at = v_now + make_interval(secs => x.timer_left_ms / 1000.0), timer_left_ms = null
     where e.event_id = p_event_id;
  elsif p_action = 'add' then
    -- A minute more, from zero if it's already over.
    update public.event_projector e
       set timer_ends_at = case when x.timer_left_ms is null then least(greatest(x.timer_ends_at, v_now) + interval '1 minute', v_now + c_max) end,
           timer_left_ms = case when x.timer_left_ms is not null then least(x.timer_left_ms + 60000, 10800000) end
     where e.event_id = p_event_id;
  end if;
  -- Pausing a paused timer, or one that's over, changes nothing.
end;
$$;
revoke execute on function public.control_projector_timer(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.control_projector_timer(uuid, text, integer) to authenticated;

-- What the room sees: as before, plus the timer.
create or replace function private.projector_payload(p_event_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event public.events;
  p public.event_projector;
  v_code text;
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
    select c.code into v_code from private.current_event_code(p_event_id) c;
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
    'timer', case when v_event.state = 'active' then private.projector_timer(p) end,
    'data', v_data,
    'title', v_event.title,
    'state', v_event.state,
    'started', now() >= v_event.starts_at,
    'over', now() >= v_event.ends_at,
    'checkin_open', v_open,
    'code', v_code,
    'capacity', v_event.capacity,
    'count', case when not coalesce(p.hide_count, false)
                  then (select count(*) from public.attendance a where a.event_id = p_event_id) end);
end;
$$;

-- For officers' screens: as before, plus the timer.
create or replace function public.projector_status(p_event_id uuid)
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
        'hide_count', x.hide_count, 'timer', private.projector_timer(x), 'epic', x.epic, 'set_by', x.set_by,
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
     where s.event_id = p_event_id and e.state = 'active' and now() < e.ends_at
       and s.seen_at > now() - interval '10 minutes'), '[]'::jsonb));
end;
$$;

-- As before, and a timer that filled the screen moves to the corner.
create or replace function public.set_projector(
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
    -- A timer that filled the screen moves to the corner, so what was just picked can be seen.
    timer_big = false,
    -- A spin stays only while its own wheel does.
    spin = case when x.item_id is not distinct from excluded.item_id then x.spin end,
    spun_at = case when x.item_id is not distinct from excluded.item_id then x.spun_at end;
end;
$$;

-- Screens hear about the timer too.
create or replace trigger event_projector_broadcast
  after insert or update of view, item_id, show_results, word_cloud, hide_count, epic, spin, set_at,
    timer_ends_at, timer_left_ms, timer_big, timer_muted on public.event_projector
  for each row execute function private.broadcast_projector_change();
