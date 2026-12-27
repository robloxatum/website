-- Paired screens that were closed stop filling the officers' list.
--
-- projector_status() leaves out a screen that hasn't asked for anything in 10
-- minutes. It's still paired, so a laptop that was only asleep carries on and is
-- back on the list. pair_projector_screen() makes room by letting go of those
-- first, so ones nobody can see never count toward the 10 per event.
--
-- Pairing now also counts as hearing from the screen. Otherwise both functions
-- are as in 20270104000000_projector.sql. No table, data or permission changes,
-- and the site from before this keeps working.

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
     where s.event_id = p_event_id and e.state = 'active' and now() < e.ends_at
       and s.seen_at > now() - interval '10 minutes'), '[]'::jsonb));
end;
$$;

create or replace function public.pair_projector_screen(p_event_id uuid, p_code text)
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
    delete from private.projector_screens s where s.event_id = p_event_id and s.seen_at <= now() - interval '10 minutes';
    if (select count(*) from private.projector_screens s where s.event_id = p_event_id) >= 10 then
      raise exception 'Up to 10 screens per event. Unpair one first' using errcode = 'P0001';
    end if;
  end if;
  -- The code goes as it's used, so it works once.
  update private.projector_screens s
     set event_id = p_event_id, code = null, code_expires_at = null, paired_by = (select auth.uid()), paired_at = now(), seen_at = now()
   where s.code = upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z]', '', 'g')) and s.event_id is null and now() < s.code_expires_at
  returning s.id into v_id;
  if v_id is null then
    raise exception 'That code doesn''t match a screen. Check the projector for the code it shows now' using errcode = 'P0002';
  end if;
  return v_id;
end;
$$;
