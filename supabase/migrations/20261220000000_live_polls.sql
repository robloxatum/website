-- Live polls at events. Built like live questions
-- (20261215000000_live_questions.sql): officer-only functions, no grants on the
-- vote tables, empty broadcasts on private channels.
--
-- * event_polls: an officer creates a poll (question up to 140 characters).
--   It starts as a draft. Officers open, close (and can re-open) and delete
--   it. One open poll per event at a time; a poll and a question can both be
--   open. Four kinds:
--     single    pick exactly 1 of 2–8 options
--     multiple  pick 1 to max picks (2..options; null = any number)
--     rating    1 to 5 stars: the 5 options ("1 star" … "5 stars") are made
--               automatically; pick exactly 1
--     quiz      single choice with ONE correct option, chosen by the officer
--               (correct_position). Reveal answer (revealed_at) stops voting
--               and, while the poll is still open, tells voters' phones the
--               correct option so each phone can say "Correct!" or "Not
--               quite" (the phone remembers its own pick; the database
--               doesn't know who picked what). Before the reveal NOTHING about
--               the correct option reaches members: not my_open_polls(), not
--               the broadcasts, and members can't read the tables.
-- * event_poll_options: the options, in order. Fixed once the poll is created.
-- * VOTES ARE ANONYMOUS TO EVERYONE, OFFICERS INCLUDED. Two tables, never
--   joined:
--     poll_voters  WHO voted in a poll (only for the one-vote rule). No picks.
--     poll_votes   WHAT was picked: one row per picked option. No voter, no
--                  time. Both ids are random (gen_random_uuid()), not
--                  sequential, so ids can't line the two tables up either.
--   Neither has any grants (no screen, export or backup can select from them).
--   Officers get counts only, through event_poll_results(). Members and
--   signed-out users get no counts at all, ever, even after voting.
--   (Only the database owner could try to match the two tables, by how the
--   rows were written; nothing the site or the API can reach does.)
-- * The database checks every vote: you're checked in to the event, the poll
--   is open (and, for a quiz, not revealed), you haven't voted, every picked
--   option belongs to THIS poll, no option twice, Single / Rating / Quiz =
--   exactly 1 pick, Multiple = 1 to max picks.
-- * Live updates: an EMPTY "changed" broadcast; clients then re-read through
--   the functions below.
--     poll:<event id>          officers and members checked in to that event
--                              (a poll opened, closed or deleted)
--     poll-results:<event id>  officers only (a vote, or any poll change)
--   Payloads are always {}.

-------------------------------------------------------------------------------
-- Tables
-------------------------------------------------------------------------------

create table public.event_polls (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (id) on delete cascade,
  -- 1–140 characters, no leading/trailing spaces or control characters.
  -- Keep in step with POLL_QUESTION_MAX in src/lib/live-polls.ts.
  question text not null
    constraint event_polls_question_check
    check (char_length(question) between 1 and 140 and question = btrim(question) and question !~ '[[:cntrl:]]'),
  kind text not null
    constraint event_polls_kind_check check (kind in ('single', 'multiple', 'rating', 'quiz')),
  -- Multiple choice only; null = any number of the options.
  max_picks smallint
    constraint event_polls_max_picks_check check (max_picks is null or (kind = 'multiple' and max_picks between 2 and 8)),
  -- Quiz only, and required for a quiz: the correct option's position.
  -- Officers only (members can't read this table).
  correct_position smallint
    constraint event_polls_correct_check check ((kind = 'quiz') = (correct_position is not null) and (correct_position is null or correct_position between 1 and 8)),
  status text not null default 'draft'
    constraint event_polls_status_check check (status in ('draft', 'open', 'closed')),
  -- auth.users, not profiles: a foreign key to profiles adds a PostgREST
  -- relationship, and nothing needs one here.
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  opened_at timestamptz,
  closed_at timestamptz,
  -- Quiz only: when an officer revealed the answer. No votes after it.
  revealed_at timestamptz,
  constraint event_polls_times_check check (
    (status = 'draft') = (opened_at is null) and (status = 'closed') = (closed_at is not null)
  ),
  constraint event_polls_revealed_check check (revealed_at is null or (kind = 'quiz' and status <> 'draft'))
);

create index event_polls_event_idx on public.event_polls (event_id, created_at desc);
-- One open poll per event.
create unique index event_polls_one_open_idx on public.event_polls (event_id) where status = 'open';

create table public.event_poll_options (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null references public.event_polls (id) on delete cascade,
  position smallint not null
    constraint event_poll_options_position_check check (position between 1 and 8),
  -- 1–60 characters. Keep in step with POLL_OPTION_MAX in src/lib/live-polls.ts.
  text text not null
    constraint event_poll_options_text_check
    check (char_length(text) between 1 and 60 and text = btrim(text) and text !~ '[[:cntrl:]]'),
  constraint event_poll_options_position_key unique (poll_id, position),
  -- Lets poll_votes require that a picked option belongs to the poll voted in.
  constraint event_poll_options_poll_option_key unique (poll_id, id)
);

-- Who voted in a poll: one row per member per poll. Never says what they picked.
create table public.poll_voters (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null references public.event_polls (id) on delete cascade,
  -- Only for the one-vote rule. Never returned by anything. If the member's
  -- account is deleted, the row stays with no voter, so totals don't change.
  user_id uuid references auth.users (id) on delete set null,
  constraint poll_voters_one_per_member unique (poll_id, user_id)
);

create index poll_voters_user_idx on public.poll_voters (user_id);

-- What was picked: one row per picked option. No voter and no time.
create table public.poll_votes (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null,
  option_id uuid not null,
  -- The option must belong to this very poll.
  constraint poll_votes_option_fkey foreign key (poll_id, option_id)
    references public.event_poll_options (poll_id, id) on delete cascade
);

create index poll_votes_poll_option_idx on public.poll_votes (poll_id, option_id);

alter table public.event_polls enable row level security;
alter table public.event_poll_options enable row level security;
alter table public.poll_voters enable row level security;
alter table public.poll_votes enable row level security;

revoke all on public.event_polls from anon, authenticated;
revoke all on public.event_poll_options from anon, authenticated;
revoke all on public.poll_voters from anon, authenticated;
revoke all on public.poll_votes from anon, authenticated;
-- Officers read polls and their options (no votes or voters in these tables).
grant select on public.event_polls to authenticated;
grant select on public.event_poll_options to authenticated;
create policy "Officers read event polls"
  on public.event_polls for select to authenticated
  using ((select private.is_officer()));
create policy "Officers read event poll options"
  on public.event_poll_options for select to authenticated
  using ((select private.is_officer()));
-- poll_voters and poll_votes: no grants and no policies. Only the functions
-- below touch them.

-------------------------------------------------------------------------------
-- Officer functions
-------------------------------------------------------------------------------

-- Tidy text the way the site does: trim, and collapse runs of spaces.
create or replace function private.poll_tidy(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g'))
$$;

-- Create a poll (as a draft: members see nothing until it's opened). Returns its id.
-- p_kind: 'single', 'multiple', 'rating' or 'quiz'.
-- p_options: 2 to 8 (not for rating: its 5 options are made here).
-- p_max_picks: Multiple only, 2 to the number of options; null = any number.
-- p_correct: Quiz only, required: the correct option's position (1 = first).
create or replace function public.create_event_poll(
  p_event_id uuid,
  p_question text,
  p_kind text,
  p_options text[] default null,
  p_max_picks int default null,
  p_correct int default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_question text := private.poll_tidy(p_question);
  v_options text[];
  v_count int;
  v_id uuid;
begin
  if not private.is_officer() then
    raise exception 'Only officers can create polls' using errcode = '42501';
  end if;
  if not exists (select 1 from public.events where id = p_event_id) then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  if char_length(v_question) not between 1 and 140 or v_question ~ '[[:cntrl:]]' then
    raise exception 'Poll questions are 1 to 140 characters' using errcode = '22023';
  end if;
  if p_kind is null or p_kind not in ('single', 'multiple', 'rating', 'quiz') then
    raise exception 'Pick a poll type' using errcode = '22023';
  end if;

  if p_kind = 'rating' then
    if coalesce(cardinality(p_options), 0) > 0 then
      raise exception 'Rating polls make their own options' using errcode = '22023';
    end if;
    v_options := array['1 star', '2 stars', '3 stars', '4 stars', '5 stars'];
  else
    select array_agg(private.poll_tidy(o) order by n) into v_options
      from unnest(p_options) with ordinality as t (o, n);
  end if;
  v_count := coalesce(cardinality(v_options), 0);
  if v_count not between 2 and 8 then
    raise exception 'Polls have 2 to 8 options' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_options) o where char_length(o) not between 1 and 60 or o ~ '[[:cntrl:]]') then
    raise exception 'Options are 1 to 60 characters' using errcode = '22023';
  end if;
  if (select count(distinct lower(o)) from unnest(v_options) o) <> v_count then
    raise exception 'Each option must be different' using errcode = '22023';
  end if;

  if p_kind <> 'multiple' and p_max_picks is not null then
    raise exception 'Max picks is only for Multiple choice' using errcode = '22023';
  end if;
  if p_kind = 'multiple' and p_max_picks is not null and p_max_picks not between 2 and v_count then
    raise exception 'Max picks is 2 to the number of options' using errcode = '22023';
  end if;
  if p_kind = 'quiz' and (p_correct is null or p_correct not between 1 and v_count) then
    raise exception 'Mark the correct option' using errcode = '22023';
  end if;
  if p_kind <> 'quiz' and p_correct is not null then
    raise exception 'Only quizzes have a correct option' using errcode = '22023';
  end if;

  insert into public.event_polls (event_id, question, kind, max_picks, correct_position, created_by)
  values (p_event_id, v_question, p_kind, p_max_picks, p_correct, (select auth.uid()))
  returning id into v_id;

  insert into public.event_poll_options (poll_id, position, text)
  select v_id, n, o from unnest(v_options) with ordinality as t (o, n);

  return v_id;
end;
$$;

-- Open a poll (a draft, or re-open a closed one): it pops up for members
-- checked in to the event. Votes already cast stay, and still count once.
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
  if exists (select 1 from public.event_polls p where p.event_id = v_poll.event_id and p.status = 'open') then
    raise exception 'Close the open poll first' using errcode = 'P0001';
  end if;
  update public.event_polls set status = 'open', opened_at = now(), closed_at = null where id = p_poll_id;
exception when unique_violation then
  -- Two officers opening polls at once: the second finds one already open.
  raise exception 'Close the open poll first' using errcode = 'P0001';
end;
$$;

-- Close a poll: the popup disappears and no more votes are taken.
create or replace function public.close_event_poll(p_poll_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can close polls' using errcode = '42501';
  end if;
  update public.event_polls set status = 'closed', closed_at = now()
   where id = p_poll_id and status = 'open';
  if not found then
    raise exception 'Poll not found or not open' using errcode = 'P0002';
  end if;
end;
$$;

-- Quiz: reveal the answer. Voting stops. On the projector the correct option
-- turns green; while the poll is still open, voters' phones say "Correct!" or
-- "Not quite" (Close takes the popup away). Works on a closed quiz too (the
-- projector only).
create or replace function public.reveal_event_poll(p_poll_id uuid)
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
    raise exception 'Only officers can reveal answers' using errcode = '42501';
  end if;
  -- FOR UPDATE: waits for votes in progress (they hold FOR SHARE), so no vote
  -- lands after the reveal.
  select * into v_poll from public.event_polls where id = p_poll_id for update;
  if v_poll.id is null then
    raise exception 'Poll not found' using errcode = 'P0002';
  end if;
  if v_poll.kind <> 'quiz' then
    raise exception 'Only quizzes have an answer to reveal' using errcode = 'P0001';
  end if;
  if v_poll.status = 'draft' then
    raise exception 'Open the quiz first' using errcode = 'P0001';
  end if;
  if v_poll.revealed_at is not null then
    raise exception 'The answer is already revealed' using errcode = 'P0001';
  end if;
  update public.event_polls set revealed_at = now() where id = p_poll_id;
end;
$$;

-- Delete a poll with its options and votes, for good. An open poll is closed
-- by this (the popup disappears, live).
create or replace function public.delete_event_poll(p_poll_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can delete polls' using errcode = '42501';
  end if;
  delete from public.event_polls where id = p_poll_id;
  if not found then
    raise exception 'Poll not found' using errcode = 'P0002';
  end if;
end;
$$;

-- A poll's results, officers only: each option (in order) with how many
-- picked it, and how many members voted (the same on every row). COUNTS ONLY:
-- never who voted, or who picked what. is_correct: the quiz's correct option
-- (officers set it; the projector shows it only after the reveal).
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
           (select count(*) from public.poll_votes v where v.poll_id = o.poll_id and v.option_id = o.id)::int,
           (select count(*) from public.poll_voters r where r.poll_id = o.poll_id)::int,
           p.correct_position is not null and o.position = p.correct_position
      from public.event_poll_options o
      join public.event_polls p on p.id = o.poll_id
     where o.poll_id = p_poll_id
     order by o.position;
end;
$$;

-------------------------------------------------------------------------------
-- Member functions
-------------------------------------------------------------------------------

-- Open polls at events the caller is checked in to, with their options (in
-- order) and whether the caller has voted. NO counts, ever.
-- correct_option_id: null until a quiz's answer is revealed. A revealed quiz
-- is listed only to members who voted in it (their phone says Correct! or Not
-- quite); there's nothing left for anyone else to do.
create or replace function public.my_open_polls()
returns table (
  poll_id uuid, event_id uuid, event_title text, question text,
  kind text, max_picks int, options jsonb, voted boolean,
  revealed boolean, correct_option_id uuid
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
         end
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

-- Vote ONCE in an open poll at an event the caller is checked in to.
-- p_option_ids: the picked options. Single, rating and quiz: exactly 1.
-- Multiple: 1 to max picks (or to every option). Each must belong to this
-- poll. No votes once a quiz's answer is revealed.
--
-- FOR SHARE on the poll row (as answer_event_question() does since
-- 20261218000000_security_review_4, L6): Close and Delete wait for a vote in
-- progress, and a vote waits for them and then sees the poll closed or gone.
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
  if v_poll.status <> 'open' or v_poll.revealed_at is not null then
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

-------------------------------------------------------------------------------
-- Realtime: empty "changed" broadcasts
-------------------------------------------------------------------------------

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
    if coalesce(new.status, '') = 'open' or coalesce(old.status, '') = 'open' then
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

create or replace function private.broadcast_poll_vote()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event uuid;
begin
  select p.event_id into v_event from public.event_polls p where p.id = new.poll_id;
  if v_event is not null then
    begin
      perform realtime.send('{}'::jsonb, 'changed', 'poll-results:' || v_event::text, true); -- never the voter or the pick
    exception when others then
      raise warning 'broadcast_poll_vote failed: %', sqlerrm;
    end;
  end if;
  return null;
end;
$$;

create trigger event_polls_broadcast
  after insert or update or delete on public.event_polls
  for each row execute function private.broadcast_poll_change();

-- One per vote (a vote has one voter row, however many picks).
create trigger poll_voters_broadcast
  after insert on public.poll_voters
  for each row execute function private.broadcast_poll_vote();

-- poll:<event id>: officers, and members checked in to that event.
create policy "Officers and checked-in members receive poll changes"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and (select realtime.topic()) ~ '^poll:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and (
      (select private.is_officer())
      or private.is_checked_in(substring((select realtime.topic()) from 6)::uuid)
    )
  );

-- poll-results:<event id>: officers only.
create policy "Officers receive poll results changes"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and (select realtime.topic()) ~ '^poll-results:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and (select private.is_officer())
  );

-------------------------------------------------------------------------------
-- Grants (Postgres grants EXECUTE to PUBLIC by default)
-------------------------------------------------------------------------------

revoke execute on function private.poll_tidy(text) from public, anon, authenticated;
revoke execute on function private.broadcast_poll_change() from public, anon, authenticated;
revoke execute on function private.broadcast_poll_vote() from public, anon, authenticated;

revoke execute on function public.create_event_poll(uuid, text, text, text[], int, int) from public, anon;
revoke execute on function public.reveal_event_poll(uuid) from public, anon;
revoke execute on function public.open_event_poll(uuid) from public, anon;
revoke execute on function public.close_event_poll(uuid) from public, anon;
revoke execute on function public.delete_event_poll(uuid) from public, anon;
revoke execute on function public.event_poll_results(uuid) from public, anon;
revoke execute on function public.my_open_polls() from public, anon;
revoke execute on function public.vote_event_poll(uuid, uuid[]) from public, anon;
grant execute on function public.create_event_poll(uuid, text, text, text[], int, int) to authenticated;
grant execute on function public.reveal_event_poll(uuid) to authenticated;
grant execute on function public.open_event_poll(uuid) to authenticated;
grant execute on function public.close_event_poll(uuid) to authenticated;
grant execute on function public.delete_event_poll(uuid) to authenticated;
grant execute on function public.event_poll_results(uuid) to authenticated;
grant execute on function public.my_open_polls() to authenticated;
grant execute on function public.vote_event_poll(uuid, uuid[]) to authenticated;
