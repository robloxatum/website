-- Raffle: a member marked "not here" is out for the rest of that wheel.
--
-- Before: a skipped draw wasn't a win, so the member stayed on the wheel and
-- could be drawn again. Now any draw on a wheel, won OR skipped, takes the
-- member off that wheel. A new wheel starts fresh (no draws yet), so they are
-- back in there, like winners.
--
-- private.raffle_pool() is the one place that decides who is still on a
-- wheel. draw_raffle_winner() draws only from it (so the server enforces this
-- whatever the site sends in p_exclude), and raffle_entrants() lists it (so
-- the projector's wheel and "N in the draw" leave them off too).

create or replace function private.raffle_pool(p_wheel_id uuid)
returns table (user_id uuid, name text)
language sql
stable
set search_path = ''
as $$
  select e.user_id, private.raffle_short_name(p.full_name)
    from public.raffle_wheels w
    cross join lateral private.raffle_eligible(w.event_id) e
    join public.profiles p on p.id = e.user_id
   where w.id = p_wheel_id
     -- Drawn on this wheel already: won it, or was marked "not here".
     and not exists (
       select 1 from public.raffle_draws d
        where d.wheel_id = w.id and d.winner_user_id = e.user_id and d.status in ('won', 'skipped')
     )
$$;

-- Unchanged: private, for the SECURITY DEFINER raffle functions only.
revoke execute on function private.raffle_pool(uuid) from public, anon, authenticated;
