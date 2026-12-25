-- A raffle draw can be saved while its reply is lost on the way to the
-- projector. Remember which winners have been shown: until then, a spin
-- returns the saved winner instead of picking someone else, and their
-- "You won" notification waits.
--
-- The site deployed before this keeps working: it calls draw_raffle_winner(),
-- whose draws count as shown.

-- Earlier draws count as shown.
alter table public.raffle_draws add column shown_at timestamptz default now();

-- Spin: the wheel's saved winner nobody has seen, or else a new draw.
create function public.spin_raffle_wheel(p_wheel_id uuid)
returns table (draw_id uuid, user_id uuid, name text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_draw uuid;
begin
  if not private.is_officer() then
    raise exception 'Only officers can run raffles' using errcode = '42501';
  end if;

  -- One spin at a time per wheel.
  perform 1 from public.raffle_wheels w where w.id = p_wheel_id for update;
  if not found then
    raise exception 'Wheel not found' using errcode = 'P0002';
  end if;

  select d.id into v_draw
    from public.raffle_draws d
   where d.wheel_id = p_wheel_id and d.status = 'won' and d.shown_at is null
   order by d.drawn_at, d.id
   limit 1;

  if v_draw is null then
    select w.draw_id into v_draw from public.draw_raffle_winner(p_wheel_id) w;
    update public.raffle_draws d set shown_at = null where d.id = v_draw;
  end if;

  return query
    select d.id, p.id, private.raffle_short_name(p.full_name)
      from public.raffle_draws d
      join public.profiles p on p.id = d.winner_user_id
     where d.id = v_draw;
end;
$$;

-- The projector has shown this winner.
create function public.mark_raffle_draw_shown(p_draw_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can run raffles' using errcode = '42501';
  end if;
  update public.raffle_draws set shown_at = now() where id = p_draw_id and shown_at is null;
end;
$$;

revoke all on function public.spin_raffle_wheel(uuid) from public, anon;
revoke all on function public.mark_raffle_draw_shown(uuid) from public, anon;
grant execute on function public.spin_raffle_wheel(uuid) to authenticated;
grant execute on function public.mark_raffle_draw_shown(uuid) to authenticated;
