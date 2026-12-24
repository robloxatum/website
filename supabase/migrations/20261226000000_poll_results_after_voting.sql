-- Poll results come out when voting is over (closed, or a quiz's answer
-- revealed), and only with 5 or more voters. Until then votes is null, and
-- officers see just how many voted: watching the bars move as one known person
-- votes would show what they picked. A closed poll with votes can't be
-- re-opened, for the same reason.
--
-- live_results: an officer chose to show this poll's results while people
-- vote (still only from 5 voters). Off unless turned on, and voters are told.
-- It can't be turned on once the poll is open or has votes, so nobody votes
-- without having been told.

alter table public.event_polls add column live_results boolean not null default false;

create function public.set_poll_live_results(p_poll_id uuid, p_on boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_poll public.event_polls%rowtype;
begin
  if not private.is_officer() then
    raise exception 'Only officers can change polls' using errcode = '42501';
  end if;
  select * into v_poll from public.event_polls where id = p_poll_id for update;
  if v_poll.id is null then
    raise exception 'Poll not found' using errcode = 'P0002';
  end if;
  if p_on is null then
    raise exception 'Pick on or off' using errcode = '22023';
  end if;
  if p_on and not v_poll.live_results and (
    v_poll.status = 'open' or v_poll.revealed_at is not null
    or exists (select 1 from public.poll_voters r where r.poll_id = p_poll_id)
  ) then
    raise exception 'Live results can only be turned on before voting starts' using errcode = 'P0001';
  end if;
  update public.event_polls set live_results = p_on where id = p_poll_id and live_results <> p_on;
end;
$$;

revoke execute on function public.set_poll_live_results(uuid, boolean) from public, anon;
grant execute on function public.set_poll_live_results(uuid, boolean) to authenticated;

create or replace function public.event_poll_results(p_poll_id uuid)
returns table (option_id uuid, option_position int, option_text text, votes int, voters int, is_correct boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can see poll results' using errcode = '42501';
  end if;
  return query
    select o.id, o.position::int, o.text,
           case when (p.live_results or p.status = 'closed' or p.revealed_at is not null) and n.voters >= 5 then
             (select count(*) from public.poll_votes v where v.poll_id = o.poll_id and v.option_id = o.id)::int
           end,
           n.voters,
           p.correct_position is not null and o.position = p.correct_position
      from public.event_poll_options o
      join public.event_polls p on p.id = o.poll_id
      cross join lateral (select count(*)::int as voters from public.poll_voters r where r.poll_id = o.poll_id) n
     where o.poll_id = p_poll_id
     order by o.position;
end;
$$;

create or replace function public.open_event_poll(p_poll_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_poll public.event_polls%rowtype;
begin
  if not private.is_officer() then
    raise exception 'Only officers can open polls' using errcode = '42501';
  end if;
  select * into v_poll from public.event_polls where id = p_poll_id for update;
  if v_poll.id is null then
    raise exception 'Poll not found' using errcode = 'P0002';
  end if;
  if v_poll.status = 'open' then
    raise exception 'This poll is already open' using errcode = 'P0001';
  end if;
  if v_poll.revealed_at is not null then
    raise exception 'This quiz''s answer was already revealed' using errcode = 'P0001';
  end if;
  -- Its results are out: more votes would show who picked what.
  if v_poll.status = 'closed' and exists (select 1 from public.poll_voters r where r.poll_id = p_poll_id) then
    raise exception 'This poll already has votes. Create a new one to ask again' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.event_polls p where p.event_id = v_poll.event_id and p.status = 'open') then
    raise exception 'Close the open poll first' using errcode = 'P0001';
  end if;
  update public.event_polls set status = 'open', opened_at = now(), closed_at = null where id = p_poll_id;
exception when unique_violation then
  -- Two officers opening polls at once: the second finds one already open.
  raise exception 'Close the open poll first' using errcode = 'P0001';
end;
$$;

-- As before, plus live_results (so the popup can tell voters). The return type
-- changes, so drop and recreate.
drop function public.my_open_polls();
create function public.my_open_polls()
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
   where p.status = 'open' and private.is_umich()
     and (p.revealed_at is null or v.voted)
   order by p.opened_at desc
$$;

revoke execute on function public.my_open_polls() from public, anon;
grant execute on function public.my_open_polls() to authenticated;
