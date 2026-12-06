-- Fixes from an independent security review (M1, M2, L1, L4, L6; accepted
-- risks L2, L3, L5 are in security-audit/10-maintenance.md).
--
-- * M2  draw_raffle_winner() no longer takes an exclude list from the caller:
--       who is on a wheel comes only from the server (private.raffle_pool).
-- * L1  skip_raffle_draw() refuses a draw whose "You won" push was already
--       claimed (notified_at set), in the same statement, so a skip and a
--       push claim can't both succeed.
-- * L6  answer_event_question() locks the question row while it checks
--       is_open and inserts, so an answer can't land after Close commits.
-- * L4  profiles.full_name comes only from the member's Google identity
--       (auth.identities), never from user metadata, which members can change
--       themselves with supabase.auth.updateUser().
-- * M1  list_question_answers() no longer returns each answer's exact time.
--       Still newest first.

-------------------------------------------------------------------------------
-- M2: no caller-supplied exclude list
-------------------------------------------------------------------------------

-- The site stopped passing p_exclude when "not here" moved into
-- private.raffle_pool (20261216000000_raffle_skip_once). Drop the two-argument
-- version so it can't be called with one at all.
drop function public.draw_raffle_winner(uuid, uuid[]);

-- Draw a winner: uniformly at random from the wheel's pool (checked-in regular
-- members who haven't won or been marked "not here" on this wheel). Records
-- the draw as won and returns it, with the winner's id and "First L.".
create function public.draw_raffle_winner(p_wheel_id uuid)
returns table (draw_id uuid, user_id uuid, name text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
  v_winner uuid;
  v_draw uuid;
begin
  if not private.is_officer() then
    raise exception 'Only officers can run raffles' using errcode = '42501';
  end if;

  -- One draw at a time per wheel: if two officers spin at once, the second
  -- waits here and then no longer sees the first one's winner.
  perform 1 from public.raffle_wheels w where w.id = p_wheel_id for update;
  if not found then
    raise exception 'Wheel not found' using errcode = 'P0002';
  end if;

  select array_agg(c.user_id order by c.user_id) into v_ids
    from private.raffle_pool(p_wheel_id) c;

  if coalesce(cardinality(v_ids), 0) = 0 then
    raise exception 'Nobody left to draw on this wheel' using errcode = 'P0001';
  end if;

  v_winner := v_ids[1 + private.secure_random_below(cardinality(v_ids))];

  insert into public.raffle_draws (wheel_id, winner_user_id, drawn_by)
  values (p_wheel_id, v_winner, (select auth.uid()))
  returning id into v_draw;

  return query
    select v_draw, p.id, private.raffle_short_name(p.full_name)
      from public.profiles p where p.id = v_winner;
end;
$$;

revoke execute on function public.draw_raffle_winner(uuid) from public, anon;
grant execute on function public.draw_raffle_winner(uuid) to authenticated;

-------------------------------------------------------------------------------
-- L1: no skip after the "You won" push is claimed
-------------------------------------------------------------------------------

-- "Not here": the draw becomes skipped, and the member leaves this wheel.
-- Refused once the win's push has been claimed (lib/push/send.ts sets
-- notified_at with "status = 'won' and notified_at is null"). Both are single
-- UPDATEs of the same row: whichever commits first wins, and the other
-- re-checks its WHERE against the committed row and changes nothing.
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
   where id = p_draw_id and status = 'won' and notified_at is null;
  if not found then
    if exists (select 1 from public.raffle_draws d where d.id = p_draw_id and d.status = 'won' and d.notified_at is not null) then
      raise exception 'This winner was already notified' using errcode = 'P0001';
    end if;
    raise exception 'Draw not found or already skipped' using errcode = 'P0002';
  end if;
end;
$$;

-------------------------------------------------------------------------------
-- L6: no answers after Close
-------------------------------------------------------------------------------

-- FOR SHARE on the question row: close_event_question()'s UPDATE (and
-- delete_event_question()'s DELETE) wait for it, and it waits for them and
-- then sees the closed (or deleted) row. Answers don't block each other.
-- (The foreign key check on insert takes only FOR KEY SHARE, which an UPDATE
-- of is_open doesn't wait for: that was the gap.)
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
-- M1: no exact answer times for officers
-------------------------------------------------------------------------------

-- The return type changes, so drop and recreate. Newest first, still.
drop function public.list_question_answers(uuid);

create function public.list_question_answers(p_question_id uuid)
returns table (id uuid, text text, shown boolean, hidden boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can read answers' using errcode = '42501';
  end if;
  -- Never the sender, and no time.
  return query
    select a.id, a.text, a.shown, a.hidden
      from public.question_answers a
     where a.question_id = p_question_id
     order by a.created_at desc, a.id;
end;
$$;

revoke execute on function public.list_question_answers(uuid) from public, anon;
grant execute on function public.list_question_answers(uuid) to authenticated;

-------------------------------------------------------------------------------
-- L4: the name comes only from Google
-------------------------------------------------------------------------------

-- Supabase Auth writes auth.identities.identity_data from Google on sign-up
-- and on every sign-in; members can't change it. raw_user_meta_data is copied
-- from Google too, but members can rewrite it any time with updateUser().

-- The name in a Google identity of the user's own email: "full_name", else
-- "name". Empty when there's no such identity or no name in it.
create or replace function private.google_name(p_identity_data jsonb, p_provider text, p_user_email text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_provider = 'google'
     and lower(p_identity_data ->> 'email') = lower(p_user_email)
    then left(btrim(coalesce(
      nullif(btrim(p_identity_data ->> 'full_name'), ''),
      p_identity_data ->> 'name',
      ''
    )), 100)
    else ''
  end
$$;

revoke execute on function private.google_name(jsonb, text, text) from public, anon, authenticated;

-- New accounts: the profile starts with no name. Supabase Auth adds the
-- Google identity right after the user, in the same transaction, and the
-- trigger below fills the name in from it.
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(new.email);
begin
  if v_email is null or v_email not like '%@umich.edu' then
    return new; -- The before-user-created hook should already have refused this.
  end if;

  insert into public.profiles (id, uniqname, full_name)
  values (new.id, split_part(v_email, '@', 1), '')
  on conflict (id) do nothing;

  return new;
end;
$$;

-- Sign-up and every sign-in with Google: set the name (non-empty names only,
-- so a missing name never wipes a saved one).
create or replace function private.sync_full_name_from_identity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
begin
  select private.google_name(new.identity_data, new.provider, u.email) into v_name
    from auth.users u where u.id = new.user_id;
  if coalesce(v_name, '') <> '' then
    update public.profiles set full_name = v_name where id = new.user_id and full_name is distinct from v_name;
  end if;
  return null;
end;
$$;

revoke execute on function private.sync_full_name_from_identity() from public, anon, authenticated;

create trigger on_auth_identity_sync_name
  after insert or update of identity_data on auth.identities
  for each row execute function private.sync_full_name_from_identity();

-- User metadata no longer touches the name.
drop trigger on_auth_user_updated_sync_name on auth.users;
drop function private.sync_full_name();

-- Existing members: back to the name in their Google identity (undoes any
-- name set through user metadata). Members without one keep their name.
update public.profiles p
   set full_name = g.name
  from (
    select distinct on (i.user_id) i.user_id, private.google_name(i.identity_data, i.provider, u.email) as name
      from auth.identities i
      join auth.users u on u.id = i.user_id
     where private.google_name(i.identity_data, i.provider, u.email) <> ''
     order by i.user_id, i.updated_at desc nulls last
  ) g
 where g.user_id = p.id
   and p.full_name is distinct from g.name;
