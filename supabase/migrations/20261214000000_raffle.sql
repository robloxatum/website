-- Officer raffle ("spin the wheel") at events.
--
-- * raffle_wheels: an event can have several wheels, each with a name
--   ("Robux gift card", spun many times; "Grand prize" at the end).
--   raffle_draws: every draw on a wheel, "won" or "skipped" (not there).
-- * WHO CAN BE ENTERED is decided in one place, private.raffle_eligible():
--   members checked in to the event who are regular members. Never officers
--   or the owner.
-- * On one wheel a member wins at most once (unique index). A new wheel starts
--   fresh: everyone eligible is back in. A skipped draw isn't a win, so that
--   member stays in.
-- * The SERVER picks the winner (draw_raffle_winner), uniformly at random from
--   pgcrypto's secure random bytes, never random(). The site only animates to
--   the result it's given.
-- * Officers can read both tables. Nobody writes them directly: the SECURITY
--   DEFINER functions below are the only way in. Only officers may call them
--   (members get permission denied); signed-out visitors can't execute them.
-- * Wheels can be renamed, and deleted while they have no winners (a wheel
--   with only skipped draws can go; its draws go with it).
-- * Push "You won …": sent by the site when the NEXT draw happens on that
--   wheel, or when the officer closes the raffle view, and only if the draw is
--   still "won". notified_at marks a win as sent, so it goes out once.
-- * Names: the functions return "First L." only. The full name comes back for
--   one draw at a time (raffle_winner_full_name), for click-to-reveal. Never
--   Roblox usernames, uniqnames or emails.

-------------------------------------------------------------------------------
-- Tables
-------------------------------------------------------------------------------

create table public.raffle_wheels (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (id) on delete cascade,
  -- 1–60 characters, no leading/trailing spaces or control characters.
  -- Keep in step with WHEEL_NAME_MAX in src/lib/raffle.ts.
  name text not null
    constraint raffle_wheels_name_check
    check (char_length(name) between 1 and 60 and name = btrim(name) and name !~ '[[:cntrl:]]'),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create index raffle_wheels_event_idx on public.raffle_wheels (event_id, created_at);

create table public.raffle_draws (
  id uuid primary key default gen_random_uuid(),
  wheel_id uuid not null references public.raffle_wheels (id) on delete cascade,
  winner_user_id uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'won'
    constraint raffle_draws_status_check check (status in ('won', 'skipped')),
  drawn_by uuid references public.profiles (id) on delete set null,
  drawn_at timestamptz not null default now(),
  -- When the winner's "You won" push was claimed for sending (lib/push/send.ts,
  -- with the secret key). Null: not sent yet.
  notified_at timestamptz
);

create index raffle_draws_wheel_idx on public.raffle_draws (wheel_id, drawn_at);
create index raffle_draws_winner_idx on public.raffle_draws (winner_user_id);
-- One win per member per wheel. Skipped draws don't count.
create unique index raffle_draws_one_win_idx on public.raffle_draws (wheel_id, winner_user_id) where status = 'won';

alter table public.raffle_wheels enable row level security;
alter table public.raffle_draws enable row level security;

revoke all on public.raffle_wheels from anon, authenticated;
revoke all on public.raffle_draws from anon, authenticated;
grant select on public.raffle_wheels to authenticated;
grant select on public.raffle_draws to authenticated;
-- No insert/update/delete grants or policies: only the functions below write.

create policy "Officers read raffle wheels"
  on public.raffle_wheels for select to authenticated
  using ((select private.is_officer()));

create policy "Officers read raffle draws"
  on public.raffle_draws for select to authenticated
  using ((select private.is_officer()));

-------------------------------------------------------------------------------
-- Helpers (private: not callable through the API)
-------------------------------------------------------------------------------

-- WHO CAN BE ENTERED IN A RAFFLE. Every raffle function goes through this one
-- rule, so this is the only place to change it.
--   In:  members checked in to the event who are regular members.
--   Out: officers, and the owner (owners are always officers too; spelled out
--        anyway).
-- To leave out another role later (e.g. committee members), add one line to
-- the where clause, such as:   and not p.is_committee
create or replace function private.raffle_eligible(p_event_id uuid)
returns table (user_id uuid)
language sql
stable
set search_path = ''
as $$
  select a.user_id
    from public.attendance a
    join public.profiles p on p.id = a.user_id
   where a.event_id = p_event_id
     and not p.is_officer
     and not p.is_owner
$$;

-- [raffle-short-name] (tests/raffle.test.mjs runs this block on its own)
-- "First L.": the first word of the name and the first letter of the last
-- word ("Alexander Villagomez" -> "Alexander V."). A trailing Jr/Sr/II/III/IV
-- is passed over ("Martin Luther King Jr." -> "Martin K."). One word: just
-- that word. No name at all: "Member".
create or replace function private.raffle_short_name(p_full_name text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_words text[] := regexp_split_to_array(
    btrim(regexp_replace(coalesce(p_full_name, ''), '\s+', ' ', 'g')), ' ');
  v_first text := left(v_words[1], 30);
  v_n int := cardinality(v_words);
  v_initial text;
begin
  if coalesce(v_first, '') = '' then
    return 'Member';
  end if;
  if v_n > 2 and lower(v_words[v_n]) ~ '^(jr|sr|ii|iii|iv)\.?$' then
    v_n := v_n - 1;
  end if;
  if v_n < 2 then
    return v_first;
  end if;
  v_initial := substring(v_words[v_n] from '[[:alpha:]]');
  if v_initial is null then
    return v_first;
  end if;
  return v_first || ' ' || upper(v_initial) || '.';
end;
$$;
-- [/raffle-short-name]

-- A uniformly random integer from 0 to p_n - 1, from pgcrypto's
-- cryptographically secure random bytes. Rejection sampling: values in the
-- uneven top slice of the 32-bit range are thrown away, so every result is
-- exactly as likely.
create or replace function private.secure_random_below(p_n int)
returns int
language plpgsql
volatile
set search_path = ''
as $$
declare
  c_range constant bigint := 4294967296; -- 2^32
  v_limit bigint;
  v_bytes bytea;
  v_value bigint;
begin
  if p_n is null or p_n < 1 then
    raise exception 'n must be at least 1' using errcode = '22023';
  end if;
  v_limit := c_range - (c_range % p_n);
  loop
    v_bytes := extensions.gen_random_bytes(4);
    v_value := (get_byte(v_bytes, 0)::bigint << 24) | (get_byte(v_bytes, 1)::bigint << 16)
             | (get_byte(v_bytes, 2)::bigint << 8) | get_byte(v_bytes, 3)::bigint;
    if v_value < v_limit then
      return (v_value % p_n)::int;
    end if;
  end loop;
end;
$$;

-- Who is still in on a wheel: everyone eligible at its event, minus the
-- members who already won this wheel.
create or replace function private.raffle_pool(p_wheel_id uuid)
returns table (user_id uuid, name text)
language sql
stable
set search_path = ''
as $$
  select e.user_id, private.raffle_short_name(p.full_name)
    from public.raffle_wheels w
    cross join lateral private.raffle_eligible(w.event_id) e
    join public.profiles p on p.id = e.user_id
   where w.id = p_wheel_id
     and not exists (
       select 1 from public.raffle_draws d
        where d.wheel_id = w.id and d.winner_user_id = e.user_id and d.status = 'won'
     )
$$;

-------------------------------------------------------------------------------
-- Officer functions
-------------------------------------------------------------------------------

-- New wheel at an event. Returns its id.
create or replace function public.create_raffle_wheel(p_event_id uuid, p_name text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_id uuid;
begin
  if not private.is_officer() then
    raise exception 'Only officers can run raffles' using errcode = '42501';
  end if;
  if not exists (select 1 from public.events where id = p_event_id) then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  if char_length(v_name) not between 1 and 60 then
    raise exception 'Wheel names are 1 to 60 characters' using errcode = '22023';
  end if;
  insert into public.raffle_wheels (event_id, name, created_by)
  values (p_event_id, v_name, (select auth.uid()))
  returning id into v_id;
  return v_id;
end;
$$;

-- Rename a wheel.
create or replace function public.rename_raffle_wheel(p_wheel_id uuid, p_name text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
begin
  if not private.is_officer() then
    raise exception 'Only officers can run raffles' using errcode = '42501';
  end if;
  if char_length(v_name) not between 1 and 60 then
    raise exception 'Wheel names are 1 to 60 characters' using errcode = '22023';
  end if;
  update public.raffle_wheels set name = v_name where id = p_wheel_id;
  if not found then
    raise exception 'Wheel not found' using errcode = 'P0002';
  end if;
end;
$$;

-- Delete a wheel, only while nobody has won it (its skipped draws go with it).
create or replace function public.delete_raffle_wheel(p_wheel_id uuid)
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
  -- Same lock as a draw, so a win can't land while the wheel is being deleted.
  perform 1 from public.raffle_wheels w where w.id = p_wheel_id for update;
  if not found then
    raise exception 'Wheel not found' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.raffle_draws d where d.wheel_id = p_wheel_id and d.status = 'won') then
    raise exception 'This wheel has winners, so it can''t be deleted' using errcode = 'P0001';
  end if;
  delete from public.raffle_wheels where id = p_wheel_id;
end;
$$;

-- Who is on the wheel right now: id and "First L." only.
create or replace function public.raffle_entrants(p_wheel_id uuid)
returns table (user_id uuid, name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can run raffles' using errcode = '42501';
  end if;
  if not exists (select 1 from public.raffle_wheels w where w.id = p_wheel_id) then
    raise exception 'Wheel not found' using errcode = 'P0002';
  end if;
  return query
    select c.user_id, c.name from private.raffle_pool(p_wheel_id) c order by c.name, c.user_id;
end;
$$;

-- Draw a winner: uniformly at random from the wheel's entrants, leaving out
-- p_exclude (members just marked "not here"). Records the draw as won and
-- returns it, with the winner's id and "First L.".
create or replace function public.draw_raffle_winner(p_wheel_id uuid, p_exclude uuid[] default '{}')
returns table (draw_id uuid, user_id uuid, name text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_exclude uuid[] := array_remove(coalesce(p_exclude, '{}'), null);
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
    from private.raffle_pool(p_wheel_id) c
   where not (c.user_id = any (v_exclude));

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

-- "Not here": the draw becomes skipped. Not a win, so they stay in.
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
  update public.raffle_draws set status = 'skipped' where id = p_draw_id and status = 'won';
  if not found then
    raise exception 'Draw not found or already skipped' using errcode = 'P0002';
  end if;
end;
$$;

-- The winner's full name for one draw (click-to-reveal on the projector).
create or replace function public.raffle_winner_full_name(p_draw_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_name text;
begin
  if not private.is_officer() then
    raise exception 'Only officers can run raffles' using errcode = '42501';
  end if;
  select coalesce(nullif(btrim(p.full_name), ''), 'Member') into v_name
    from public.raffle_draws d
    join public.profiles p on p.id = d.winner_user_id
   where d.id = p_draw_id;
  if not found then
    raise exception 'Draw not found' using errcode = 'P0002';
  end if;
  return v_name;
end;
$$;

-------------------------------------------------------------------------------
-- Grants (Postgres grants EXECUTE to PUBLIC by default)
-------------------------------------------------------------------------------

revoke execute on function private.raffle_eligible(uuid) from public, anon, authenticated;
revoke execute on function private.raffle_short_name(text) from public, anon, authenticated;
revoke execute on function private.secure_random_below(int) from public, anon, authenticated;
revoke execute on function private.raffle_pool(uuid) from public, anon, authenticated;

revoke execute on function public.create_raffle_wheel(uuid, text) from public, anon;
revoke execute on function public.rename_raffle_wheel(uuid, text) from public, anon;
revoke execute on function public.delete_raffle_wheel(uuid) from public, anon;
revoke execute on function public.raffle_entrants(uuid) from public, anon;
revoke execute on function public.draw_raffle_winner(uuid, uuid[]) from public, anon;
revoke execute on function public.skip_raffle_draw(uuid) from public, anon;
revoke execute on function public.raffle_winner_full_name(uuid) from public, anon;
grant execute on function public.create_raffle_wheel(uuid, text) to authenticated;
grant execute on function public.rename_raffle_wheel(uuid, text) to authenticated;
grant execute on function public.delete_raffle_wheel(uuid) to authenticated;
grant execute on function public.raffle_entrants(uuid) to authenticated;
grant execute on function public.draw_raffle_winner(uuid, uuid[]) to authenticated;
grant execute on function public.skip_raffle_draw(uuid) to authenticated;
grant execute on function public.raffle_winner_full_name(uuid) to authenticated;
