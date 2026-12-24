-- A poll or live question left open stops with its event: not shown to members
-- and no votes or answers from an hour after the event ends (so one that runs
-- late still works), or once it's cancelled or archived. Officers can't open one
-- then either (nobody would see it).

create function private.event_is_on(p_event_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.events e
     where e.id = p_event_id and e.state = 'active' and now() < e.ends_at + interval '1 hour'
  )
$$;
revoke execute on function private.event_is_on(uuid) from public, anon, authenticated;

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
   where p.status = 'open' and private.is_umich() and private.event_is_on(p.event_id)
     and (p.revealed_at is null or v.voted)
   order by p.opened_at desc
$$;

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
  insert into public.poll_votes (poll_id, option_id) select p_poll_id, x from unnest(p_option_ids) x;
exception when unique_violation then
  raise exception 'You already voted in this poll' using errcode = 'P0001';
end;
$$;

create or replace function public.my_open_questions()
returns table (question_id uuid, event_id uuid, event_title text, text text, answered boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select q.id, q.event_id, e.title, q.text,
         exists (select 1 from public.question_answers a where a.question_id = q.id and a.sender_id = (select auth.uid()))
    from public.event_questions q
    join public.events e on e.id = q.event_id
    join public.attendance t on t.event_id = q.event_id and t.user_id = (select auth.uid())
   where q.is_open and private.is_umich() and private.event_is_on(q.event_id)
   order by q.created_at desc
$$;

create or replace function public.answer_event_question(p_question_id uuid, p_text text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_text text := btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g'));
  v_question public.event_questions%rowtype;
begin
  if v_uid is null or not private.is_umich() then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  select * into v_question from public.event_questions where id = p_question_id for share;
  if v_question.id is null or not exists (
    select 1 from public.attendance a where a.event_id = v_question.event_id and a.user_id = v_uid
  ) then
    -- Same answer whether the question doesn't exist or isn't yours to see.
    raise exception 'Only members checked in to this event can answer' using errcode = '42501';
  end if;
  if not v_question.is_open or not private.event_is_on(v_question.event_id) then
    raise exception 'This question is closed' using errcode = 'P0001';
  end if;
  if char_length(v_text) not between 1 and 50 then
    raise exception 'Answers are 1 to 50 characters' using errcode = '22023';
  end if;
  insert into public.question_answers (question_id, sender_id, text) values (p_question_id, v_uid, v_text);
exception when unique_violation then
  raise exception 'You already answered this question' using errcode = 'P0001';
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
  if not private.event_is_on(v_poll.event_id) then
    raise exception 'This event is over, so members won''t see polls' using errcode = 'P0001';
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

create or replace function public.ask_event_question(p_event_id uuid, p_text text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_text text := btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g'));
  v_id uuid;
begin
  if not private.is_officer() then
    raise exception 'Only officers can ask questions' using errcode = '42501';
  end if;
  if not exists (select 1 from public.events where id = p_event_id) then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  if not private.event_is_on(p_event_id) then
    raise exception 'This event is over, so members won''t see questions' using errcode = 'P0001';
  end if;
  if char_length(v_text) not between 1 and 140 then
    raise exception 'Questions are 1 to 140 characters' using errcode = '22023';
  end if;
  if exists (select 1 from public.event_questions q where q.event_id = p_event_id and q.is_open) then
    raise exception 'Close the open question first' using errcode = 'P0001';
  end if;
  insert into public.event_questions (event_id, text, created_by)
  values (p_event_id, v_text, (select auth.uid()))
  returning id into v_id;
  return v_id;
exception when unique_violation then
  -- Two officers asking at once: the second finds one already open.
  raise exception 'Close the open question first' using errcode = 'P0001';
end;
$$;
