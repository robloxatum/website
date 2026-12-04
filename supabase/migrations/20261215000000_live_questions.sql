-- Live questions at events.
--
-- * event_questions: an officer asks a question (up to 140 characters) at an
--   event; one can be open per event at a time; Close ends it. Past questions
--   stay, with their answers.
-- * question_answers: members checked in to the event answer (up to 50
--   characters), ONE answer per member per question (unique index).
-- * ANSWERS ARE ANONYMOUS TO EVERYONE, OFFICERS INCLUDED. sender_id is stored
--   only so the one-answer rule can be enforced. Nobody can read the table
--   (no grants at all, so no screen, export or backup can select from it), and
--   no function returns sender_id. Officers see answers only through
--   list_question_answers(): id, text, shown, hidden, created_at.
-- * Officers Show an answer (it goes on the projector) or Hide it.
-- * Live updates: an EMPTY "changed" broadcast; clients then re-read through
--   the functions below.
--     question:<event id>  officers and members checked in to that event
--     answers:<event id>   officers only
--   Payloads are always {}: never a sender, never even the text.

-------------------------------------------------------------------------------
-- Tables
-------------------------------------------------------------------------------

create table public.event_questions (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (id) on delete cascade,
  -- 1–140 characters, no leading/trailing spaces or control characters.
  -- Keep in step with QUESTION_MAX in src/lib/live-questions.ts.
  text text not null
    constraint event_questions_text_check
    check (char_length(text) between 1 and 140 and text = btrim(text) and text !~ '[[:cntrl:]]'),
  is_open boolean not null default true,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  constraint event_questions_closed_check check (is_open = (closed_at is null))
);

create index event_questions_event_idx on public.event_questions (event_id, created_at desc);
-- One open question per event.
create unique index event_questions_one_open_idx on public.event_questions (event_id) where is_open;

create table public.question_answers (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references public.event_questions (id) on delete cascade,
  -- Only to enforce one answer per member. Never returned by anything. If the
  -- member's account is deleted, the answer stays, with no sender.
  sender_id uuid references public.profiles (id) on delete set null,
  -- 1–50 characters, no leading/trailing spaces or control characters.
  -- Keep in step with ANSWER_MAX in src/lib/live-questions.ts.
  text text not null
    constraint question_answers_text_check
    check (char_length(text) between 1 and 50 and text = btrim(text) and text !~ '[[:cntrl:]]'),
  shown boolean not null default false,
  hidden boolean not null default false,
  created_at timestamptz not null default now(),
  constraint question_answers_one_per_member unique (question_id, sender_id),
  constraint question_answers_shown_or_hidden check (not (shown and hidden))
);

create index question_answers_question_idx on public.question_answers (question_id, created_at desc);
create index question_answers_sender_idx on public.question_answers (sender_id);

alter table public.event_questions enable row level security;
alter table public.question_answers enable row level security;

revoke all on public.event_questions from anon, authenticated;
revoke all on public.question_answers from anon, authenticated;
-- Officers read questions (no answers or senders in this table).
grant select on public.event_questions to authenticated;
create policy "Officers read event questions"
  on public.event_questions for select to authenticated
  using ((select private.is_officer()));
-- question_answers: no grants and no policies. Only the functions below touch it.

-------------------------------------------------------------------------------
-- Officer functions
-------------------------------------------------------------------------------

-- Ask a question at an event. Returns its id.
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

-- Close a question: the popup disappears and no more answers are taken.
create or replace function public.close_event_question(p_question_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can close questions' using errcode = '42501';
  end if;
  update public.event_questions set is_open = false, closed_at = now()
   where id = p_question_id and is_open;
  if not found then
    raise exception 'Question not found or already closed' using errcode = 'P0002';
  end if;
end;
$$;

-- A question's answers, newest first. NEVER the sender.
create or replace function public.list_question_answers(p_question_id uuid)
returns table (id uuid, text text, shown boolean, hidden boolean, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can read answers' using errcode = '42501';
  end if;
  return query
    select a.id, a.text, a.shown, a.hidden, a.created_at
      from public.question_answers a
     where a.question_id = p_question_id
     order by a.created_at desc, a.id;
end;
$$;

-- Show an answer on the projector (un-hides it).
create or replace function public.show_question_answer(p_answer_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can show answers' using errcode = '42501';
  end if;
  update public.question_answers set shown = true, hidden = false where id = p_answer_id;
  if not found then
    raise exception 'Answer not found' using errcode = 'P0002';
  end if;
end;
$$;

-- Hide an answer (takes it off the projector).
create or replace function public.hide_question_answer(p_answer_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can hide answers' using errcode = '42501';
  end if;
  update public.question_answers set shown = false, hidden = true where id = p_answer_id;
  if not found then
    raise exception 'Answer not found' using errcode = 'P0002';
  end if;
end;
$$;

-------------------------------------------------------------------------------
-- Member functions
-------------------------------------------------------------------------------

-- Open questions at events the caller is checked in to, and whether they've
-- answered each one already. Nothing about anyone else's answers.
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
   where q.is_open and private.is_umich()
   order by q.created_at desc
$$;

-- Send ONE answer to an open question at an event the caller is checked in to.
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
  select * into v_question from public.event_questions where id = p_question_id;
  if v_question.id is null or not exists (
    select 1 from public.attendance a where a.event_id = v_question.event_id and a.user_id = v_uid
  ) then
    -- Same answer whether the question doesn't exist or isn't yours to see.
    raise exception 'Only members checked in to this event can answer' using errcode = '42501';
  end if;
  if not v_question.is_open then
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

-------------------------------------------------------------------------------
-- Realtime: empty "changed" broadcasts
-------------------------------------------------------------------------------

create or replace function private.broadcast_question_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform realtime.send('{}'::jsonb, 'changed', 'question:' || coalesce(new.event_id, old.event_id)::text, true);
    -- Officers' screens list the open question's answers too.
    perform realtime.send('{}'::jsonb, 'changed', 'answers:' || coalesce(new.event_id, old.event_id)::text, true);
  exception when others then
    -- A missed live update must never block asking or closing (clients also poll).
    raise warning 'broadcast_question_change failed: %', sqlerrm;
  end;
  return null;
end;
$$;

create or replace function private.broadcast_answer_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event uuid;
begin
  select q.event_id into v_event from public.event_questions q where q.id = coalesce(new.question_id, old.question_id);
  if v_event is not null then
    begin
      perform realtime.send('{}'::jsonb, 'changed', 'answers:' || v_event::text, true); -- never the sender or text
    exception when others then
      raise warning 'broadcast_answer_change failed: %', sqlerrm;
    end;
  end if;
  return null;
end;
$$;

create trigger event_questions_broadcast
  after insert or update or delete on public.event_questions
  for each row execute function private.broadcast_question_change();

create trigger question_answers_broadcast
  after insert or update or delete on public.question_answers
  for each row execute function private.broadcast_answer_change();

-- question:<event id>: officers, and members checked in to that event.
create policy "Officers and checked-in members receive question changes"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and (select realtime.topic()) ~ '^question:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and (
      (select private.is_officer())
      or private.is_checked_in(substring((select realtime.topic()) from 10)::uuid)
    )
  );

-- answers:<event id>: officers only.
create policy "Officers receive answer changes"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and (select realtime.topic()) ~ '^answers:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and (select private.is_officer())
  );

-------------------------------------------------------------------------------
-- Grants (Postgres grants EXECUTE to PUBLIC by default)
-------------------------------------------------------------------------------

revoke execute on function private.broadcast_question_change() from public, anon, authenticated;
revoke execute on function private.broadcast_answer_change() from public, anon, authenticated;

revoke execute on function public.ask_event_question(uuid, text) from public, anon;
revoke execute on function public.close_event_question(uuid) from public, anon;
revoke execute on function public.list_question_answers(uuid) from public, anon;
revoke execute on function public.show_question_answer(uuid) from public, anon;
revoke execute on function public.hide_question_answer(uuid) from public, anon;
revoke execute on function public.my_open_questions() from public, anon;
revoke execute on function public.answer_event_question(uuid, text) from public, anon;
grant execute on function public.ask_event_question(uuid, text) to authenticated;
grant execute on function public.close_event_question(uuid) to authenticated;
grant execute on function public.list_question_answers(uuid) to authenticated;
grant execute on function public.show_question_answer(uuid) to authenticated;
grant execute on function public.hide_question_answer(uuid) to authenticated;
grant execute on function public.my_open_questions() to authenticated;
grant execute on function public.answer_event_question(uuid, text) to authenticated;
