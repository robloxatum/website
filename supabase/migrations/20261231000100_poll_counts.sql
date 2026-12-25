-- Poll votes are kept as one count per option, not one row per vote.
--
-- public.poll_voters still says who voted (for one vote each), never what they
-- picked. The site and its results stay the same.

begin;

create table private.poll_counts (
  option_id uuid primary key,
  poll_id uuid not null,
  votes int not null default 0 check (votes >= 0),
  -- The option must belong to this very poll.
  constraint poll_counts_option_fkey foreign key (poll_id, option_id)
    references public.event_poll_options (poll_id, id) on delete cascade
);
create index poll_counts_poll_idx on private.poll_counts (poll_id);
alter table private.poll_counts enable row level security;
revoke all on private.poll_counts from public, anon, authenticated, service_role;

-- No votes while they're counted.
lock table public.poll_votes, public.poll_voters in access exclusive mode;

insert into private.poll_counts (option_id, poll_id, votes)
select o.id, o.poll_id, (select count(*) from public.poll_votes v where v.option_id = o.id)
  from public.event_poll_options o
 order by o.id;

do $$ begin
  if (select coalesce(sum(votes), 0) from private.poll_counts) <> (select count(*) from public.poll_votes) then
    raise exception 'The counts don''t add up to the votes';
  end if;
end $$;

create or replace function public.vote_event_poll(p_poll_id uuid, p_option_ids uuid[])
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_poll public.event_polls%rowtype;
  v_picks int := coalesce(cardinality(p_option_ids), 0);
  v_max int;
begin
  if v_uid is null or not private.is_umich() then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  select * into v_poll from public.event_polls where id = p_poll_id for share;
  if v_poll.id is null or not exists (
    select 1 from public.attendance a where a.event_id = v_poll.event_id and a.user_id = v_uid
  ) then
    -- Same answer whether the poll doesn't exist or isn't yours to see.
    raise exception 'Only members checked in to this event can vote' using errcode = '42501';
  end if;
  if v_poll.status <> 'open' or v_poll.revealed_at is not null or not private.event_is_on(v_poll.event_id) then
    raise exception 'This poll is closed' using errcode = 'P0001';
  end if;

  if v_picks = 0 or array_position(p_option_ids, null) is not null or exists (
    select 1 from unnest(p_option_ids) x
     where not exists (select 1 from public.event_poll_options o where o.poll_id = p_poll_id and o.id = x)
  ) then
    raise exception 'Pick from this poll''s options' using errcode = '22023';
  end if;
  if (select count(distinct x) from unnest(p_option_ids) x) <> v_picks then
    raise exception 'Pick each option once' using errcode = '22023';
  end if;
  if v_poll.kind <> 'multiple' then
    if v_picks <> 1 then
      raise exception 'Pick one option' using errcode = '22023';
    end if;
  else
    v_max := coalesce(v_poll.max_picks, (select count(*) from public.event_poll_options o where o.poll_id = p_poll_id));
    if v_picks > v_max then
      raise exception 'Pick up to % options', v_max using errcode = '22023';
    end if;
  end if;

  insert into public.poll_voters (poll_id, user_id) values (p_poll_id, v_uid);
  -- Every option's row is written on every vote, picked or not, so nothing about
  -- the rows shows which one a vote changed. In order, so votes can't deadlock.
  insert into private.poll_counts as c (poll_id, option_id, votes)
  select o.poll_id, o.id, (o.id = any (p_option_ids))::int
    from public.event_poll_options o
   where o.poll_id = p_poll_id
   order by o.id
  on conflict (option_id) do update set votes = c.votes + excluded.votes;
exception when unique_violation then
  raise exception 'You already voted in this poll' using errcode = 'P0001';
end;
$$;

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
             coalesce((select c.votes from private.poll_counts c where c.option_id = o.id), 0)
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

drop table public.poll_votes;

commit;
