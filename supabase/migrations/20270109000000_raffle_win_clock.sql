-- "You won!" shows as soon as a win is marked announced.
--
-- The site's server writes notified_at with its own clock, and my_raffle_wins()
-- only counted it once the database's clock had got there too. With the database
-- a few milliseconds behind, the phone asked, was told "nothing", and only
-- looked again up to 30 seconds later. Now a win that's marked announced
-- counts, whatever its time says. One that nobody announced still waits until
-- it's due, and both still go after 12 hours.
--
-- Only this function changes; no table or data changes.

create or replace function public.my_raffle_wins()
returns table (draw_id uuid, event_id uuid, event_title text, prize text)
language sql
stable
security definer
set search_path = ''
as $$
  select d.id, e.id, e.title, w.name
    from public.raffle_draws d
    join public.raffle_wheels w on w.id = d.wheel_id
    join public.events e on e.id = w.event_id
    cross join lateral (select least(d.notified_at, private.raffle_win_due_at(d.id)) as told_at) t
   where d.winner_user_id = (select auth.uid())
     and private.is_umich()
     and d.status = 'won'
     and (d.notified_at is not null or t.told_at <= now())
     and t.told_at > now() - interval '12 hours'
   order by t.told_at desc
$$;
