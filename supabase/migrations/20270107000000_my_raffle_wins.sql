-- "You won!" on the winner's own phone, and wins that announce themselves.
--
-- A win is announced (notified_at is set, and the "You won" notification goes
-- out) when an officer spins again or takes the wheel off the screen. If nobody
-- does, it's now due by itself: 2 minutes after the wheel stops, or when the
-- event ends if that comes first (a spin after the end still gets its 2 minutes).
--
-- private.raffle_win_due_at(): that moment, for one draw. Three things use it:
--   my_raffle_wins(): the caller's own wins, with the prize and the event, for 12
--     hours after they're announced or due. The phone doesn't wait for the server.
--   skip_raffle_draw(): "Not here?" is refused once a win is due, as it already
--     was once it was announced, so a phone never says it and takes it back.
--   claim_due_raffle_wins(): for the site's server only, which then sends the
--     notifications. Each win is claimed once. Wins due over 12 hours ago (all
--     the old ones) are left alone. raffle_win_due_in() says how long to wait.
--
-- The moment a win is announced, an empty "changed" goes to wins:<winner's id>,
-- which only that person may listen to. It says nothing about who or what.
--
-- No table or data changes: raffle_draws itself stays readable by officers only,
-- and the site from before this keeps working.

create function private.raffle_win_due_at(p_draw_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select case
           -- Never shown, as far as we know (its reply got lost): the end of the event.
           when t.stopped_at is null then greatest(e.ends_at, d.drawn_at + interval '2 minutes')
           when t.stopped_at >= e.ends_at then t.stopped_at + interval '2 minutes'
           else least(t.stopped_at + interval '2 minutes', e.ends_at)
         end
    from public.raffle_draws d
    join public.raffle_wheels w on w.id = d.wheel_id
    join public.events e on e.id = w.event_id
    left join public.event_projector x on x.event_id = e.id and x.spin ->> 'draw_id' = d.id::text
    -- Spun on the projector: it has stopped 16 seconds later, even if every officer's screen is off by then.
    cross join lateral (select least(d.shown_at, x.spun_at + interval '16 seconds') as stopped_at) t
   where d.id = p_draw_id
$$;
revoke execute on function private.raffle_win_due_at(uuid) from public, anon, authenticated, service_role;

create function public.my_raffle_wins()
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
     and t.told_at <= now()
     and t.told_at > now() - interval '12 hours'
   order by t.told_at desc
$$;
revoke execute on function public.my_raffle_wins() from public, anon;
grant execute on function public.my_raffle_wins() to authenticated;

-- As in 20261218000000_security_review_4.sql, plus the due check.
create or replace function public.skip_raffle_draw(p_draw_id uuid)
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
  update public.raffle_draws set status = 'skipped'
   where id = p_draw_id and status = 'won' and notified_at is null
     and private.raffle_win_due_at(id) > now();
  if not found then
    if exists (select 1 from public.raffle_draws d where d.id = p_draw_id and d.status = 'won') then
      raise exception 'This winner was already notified' using errcode = 'P0001';
    end if;
    raise exception 'Draw not found or already skipped' using errcode = 'P0002';
  end if;
end;
$$;

create function public.claim_due_raffle_wins()
returns setof uuid
language sql
volatile
security definer
set search_path = ''
as $$
  update public.raffle_draws d set notified_at = now()
   where d.status = 'won' and d.notified_at is null
     and private.raffle_win_due_at(d.id) between now() - interval '12 hours' and now()
  returning d.id
$$;

-- Seconds until this win is due (0 or less: now). Null: skipped, announced or gone.
create function public.raffle_win_due_in(p_draw_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select ceil(extract(epoch from private.raffle_win_due_at(d.id) - now()))::integer
    from public.raffle_draws d
   where d.id = p_draw_id and d.status = 'won' and d.notified_at is null
$$;
revoke execute on function public.claim_due_raffle_wins() from public, anon, authenticated;
revoke execute on function public.raffle_win_due_in(uuid) from public, anon, authenticated;
grant execute on function public.claim_due_raffle_wins() to service_role;
grant execute on function public.raffle_win_due_in(uuid) to service_role;

create function private.broadcast_raffle_win()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform realtime.send('{}'::jsonb, 'changed', 'wins:' || new.winner_user_id::text, true);
  exception when others then
    raise warning 'broadcast_raffle_win failed: %', sqlerrm; -- never undoes the win
  end;
  return null;
end;
$$;
revoke execute on function private.broadcast_raffle_win() from public, anon, authenticated;

create trigger raffle_draws_broadcast_win
  after update of notified_at on public.raffle_draws
  for each row
  when (old.notified_at is null and new.notified_at is not null and new.status = 'won')
  execute function private.broadcast_raffle_win();

create policy "Members hear about their own raffle wins"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and (select private.is_umich())
    and (select realtime.topic()) = 'wins:' || (select auth.uid())::text
  );
