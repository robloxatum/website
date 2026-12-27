-- "You won!" on the winner's own phone.
--
-- my_raffle_wins(): the caller's own wins from the last 12 hours, with the prize
-- and the event. Only wins that were announced (notified_at is set when the
-- "You won" notification goes out, after the officers' chance to say "Not
-- here"), so a phone never says it before the room has seen it or takes it back.
--
-- The moment a win is announced, an empty "changed" goes to wins:<winner's id>,
-- which only that person may listen to. It says nothing about who or what.
--
-- Only adds things: no table or data changes, raffle_draws itself stays readable
-- by officers only, and the site from before this keeps working.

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
   where d.winner_user_id = (select auth.uid())
     and private.is_umich()
     and d.status = 'won'
     and d.notified_at > now() - interval '12 hours'
   order by d.notified_at desc
$$;
revoke execute on function public.my_raffle_wins() from public, anon;
grant execute on function public.my_raffle_wins() to authenticated;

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
