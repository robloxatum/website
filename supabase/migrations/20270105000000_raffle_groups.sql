-- Who can win a raffle, wheel by wheel. Regular members always can. Committee
-- members, directors and officers only if the wheel was made to include them;
-- each is a switch when a wheel is made, off by default, fixed after that. The
-- owner never can.
-- Until now committee members were in every draw: wheels made before this keep that.

begin;

alter table public.raffle_wheels
  add column include_committee boolean not null default false,
  add column include_directors boolean not null default false,
  add column include_officers boolean not null default false;
update public.raffle_wheels set include_committee = true;
-- (Officers can already read the table; nobody can write to it directly.)

-- Fixed once the wheel is made, whatever does it.
create function private.keep_raffle_groups()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.include_committee, new.include_directors, new.include_officers)
     is distinct from (old.include_committee, old.include_directors, old.include_officers) then
    raise exception 'Who a wheel includes can''t be changed once it''s made' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger raffle_wheels_keep_groups
  before update on public.raffle_wheels
  for each row execute function private.keep_raffle_groups();
revoke execute on function private.keep_raffle_groups() from public, anon, authenticated;

-- Who is entered: checked in to the event, not marked as left, and in a group
-- this wheel includes. "Officers" are officers without the Director title.
create function private.raffle_eligible(p_event_id uuid, p_committee boolean, p_directors boolean, p_officers boolean)
returns table (user_id uuid)
language sql
stable
set search_path = ''
as $$
  select a.user_id
    from public.attendance a
    join public.profiles p on p.id = a.user_id
   where a.event_id = p_event_id
     and not p.is_owner
     and p.deactivated_at is null
     and case
           when p.is_officer and p.club_title = 'director' then p_directors
           when p.is_officer then p_officers
           when p.club_title = 'committee' then p_committee
           else true
         end
     and not exists (
       select 1 from public.event_presence h
        where h.event_id = a.event_id and h.user_id = a.user_id and h.status = 'left'
     )
$$;
revoke execute on function private.raffle_eligible(uuid, boolean, boolean, boolean) from public, anon, authenticated;

-- As before, with the wheel's groups.
create or replace function private.raffle_pool(p_wheel_id uuid)
returns table (user_id uuid, name text)
language sql
stable
set search_path = ''
as $$
  select e.user_id, private.raffle_short_name(p.full_name)
    from public.raffle_wheels w
    cross join lateral private.raffle_eligible(w.event_id, w.include_committee, w.include_directors, w.include_officers) e
    join public.profiles p on p.id = e.user_id
   where w.id = p_wheel_id
     -- Drawn on this wheel already: won it, or was marked "not here".
     and not exists (
       select 1 from public.raffle_draws d
        where d.wheel_id = w.id and d.winner_user_id = e.user_id and d.status in ('won', 'skipped')
     )
$$;
drop function private.raffle_eligible(uuid);

-- As before, with the three switches. Left out, they're off.
drop function public.create_raffle_wheel(uuid, text);
create function public.create_raffle_wheel(
  p_event_id uuid,
  p_name text,
  p_include_committee boolean default false,
  p_include_directors boolean default false,
  p_include_officers boolean default false
)
returns uuid
language plpgsql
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
  insert into public.raffle_wheels (event_id, name, created_by, include_committee, include_directors, include_officers)
  values (p_event_id, v_name, (select auth.uid()),
          coalesce(p_include_committee, false), coalesce(p_include_directors, false), coalesce(p_include_officers, false))
  returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.create_raffle_wheel(uuid, text, boolean, boolean, boolean) from public, anon;
grant execute on function public.create_raffle_wheel(uuid, text, boolean, boolean, boolean) to authenticated;

notify pgrst, 'reload schema';

commit;
