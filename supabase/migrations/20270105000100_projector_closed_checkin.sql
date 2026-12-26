-- Fix: the projector failed while check-in wasn't open (before an event, or
-- after it), on any database connection that hadn't yet shown one with check-in
-- open. The code was kept in a variable that had no shape until it was filled in;
-- now it's plain text, empty while check-in is closed. Nothing else changes.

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
