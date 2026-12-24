-- A revealed quiz stays available to the people who voted in it for 5 minutes
-- after the reveal, even if it's closed (straight after, or before the reveal),
-- so slow phones still get Correct! or Not quite. No votes after a reveal, as before.

create or replace function public.my_open_polls()
returns table (
  poll_id uuid, event_id uuid, event_title text, question text,
  kind text, max_picks int, options jsonb, voted boolean,
  revealed boolean, correct_option_id uuid, live_results boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.event_id, e.title, p.question, p.kind, p.max_picks::int,
         (select jsonb_agg(jsonb_build_object('id', o.id, 'text', o.text) order by o.position)
            from public.event_poll_options o where o.poll_id = p.id),
         v.voted,
         p.revealed_at is not null,
         -- Only once revealed. Never before.
         case when p.revealed_at is not null then
           (select o.id from public.event_poll_options o where o.poll_id = p.id and o.position = p.correct_position)
         end,
         p.live_results
    from public.event_polls p
    join public.events e on e.id = p.event_id
    join public.attendance t on t.event_id = p.event_id and t.user_id = (select auth.uid())
    cross join lateral (
      select exists (select 1 from public.poll_voters r where r.poll_id = p.id and r.user_id = (select auth.uid())) as voted
    ) v
   where (p.status = 'open' or (p.status = 'closed' and p.revealed_at > now() - interval '5 minutes'))
     and private.is_umich() and private.event_is_on(p.event_id)
     and (p.revealed_at is null or v.voted)
   order by p.opened_at desc
$$;

create or replace function private.broadcast_poll_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event uuid := coalesce(new.event_id, old.event_id);
begin
  begin
    -- Members only see open polls: tell them when one opens, closes or goes.
    -- Or when a closed quiz's answer is revealed.
    if coalesce(new.status, '') = 'open' or coalesce(old.status, '') = 'open'
       or (tg_op = 'UPDATE' and new.revealed_at is distinct from old.revealed_at) then
      perform realtime.send('{}'::jsonb, 'changed', 'poll:' || v_event::text, true);
    end if;
    -- Officers' screens and the projector list every poll.
    perform realtime.send('{}'::jsonb, 'changed', 'poll-results:' || v_event::text, true);
  exception when others then
    -- A missed live update must never block a poll change (clients also poll).
    raise warning 'broadcast_poll_change failed: %', sqlerrm;
  end;
  return null;
end;
$$;
