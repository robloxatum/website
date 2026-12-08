-- Manual attendance: the owner can mark a member as attended (for example when
-- their phone died or the check-in didn't go through), and undo that.
--
-- * attendance.is_manual / added_by: which rows were added by hand, and by
--   whom. Normal check-ins keep is_manual = false and added_by = null.
--   checked_in_at stays the real time the row was written (for a manual entry,
--   when it was added).
-- * public.owner_add_attendance() / public.owner_remove_attendance(): owner
--   only (private.is_owner(), 42501 for anyone else). They work whether
--   check-in is open or closed, and after the event has ended.
-- * Remove only ever deletes a manual entry, never a real check-in.
-- * Officers' direct delete (the Remove button) now skips manual entries, so
--   only the owner can take one back.
-- * Manual entries count as attendance everywhere (profile, exports, raffle
--   eligibility, live count broadcast) except check-in timing in
--   officer_analytics(), which they'd skew.

-- added_by references auth.users, NOT public.profiles: a second foreign key to
-- profiles would make PostgREST's attendance -> profiles(...) embeds ambiguous
-- ("more than one relationship"), breaking every attendee list, including the
-- code deployed now. auth isn't exposed through the API, so this adds none.
alter table public.attendance
  add column is_manual boolean not null default false,
  add column added_by uuid references auth.users (id) on delete set null,
  -- Only manual entries name who added them. (added_by goes null if that
  -- account is deleted; the entry stays manual.)
  add constraint attendance_added_by_only_manual check (added_by is null or is_manual);

-- check_in() inserts only (event_id, user_id), so normal check-ins get the
-- defaults above. Nobody has an INSERT grant on attendance.

-------------------------------------------------------------------------------
-- Officers' direct delete: real check-ins only
-------------------------------------------------------------------------------

drop policy "Officers remove attendance" on public.attendance;
create policy "Officers remove check-ins (manual entries: owner only)"
  on public.attendance for delete to authenticated
  using ((select private.is_officer()) and not is_manual);

-------------------------------------------------------------------------------
-- Add: owner only, existing umich.edu members only, events that have started
-------------------------------------------------------------------------------

-- Returns 'added', or 'already_attended' (nothing changed) when the member
-- already has a check-in or manual entry for the event.
create function public.owner_add_attendance(p_event_id uuid, p_user_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_starts_at timestamptz;
begin
  if not private.is_owner() then
    raise exception 'Only the owner can mark attendance by hand' using errcode = '42501';
  end if;

  select e.starts_at into v_starts_at from public.events e where e.id = p_event_id;
  if not found then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  if v_starts_at > now() then
    raise exception 'That event hasn''t started yet' using errcode = '22023';
  end if;

  -- Someone who has signed up (has a profile) with a umich.edu account.
  if not exists (
    select 1
      from public.profiles p
      join auth.users u on u.id = p.id
     where p.id = p_user_id
       and lower(u.email) like '%@umich.edu'
  ) then
    raise exception 'Member not found' using errcode = 'P0002';
  end if;

  insert into public.attendance (event_id, user_id, is_manual, added_by)
  values (p_event_id, p_user_id, true, (select auth.uid()))
  on conflict (event_id, user_id) do nothing;

  if not found then
    return 'already_attended';
  end if;
  return 'added';
end;
$$;

revoke execute on function public.owner_add_attendance(uuid, uuid) from public, anon;
grant execute on function public.owner_add_attendance(uuid, uuid) to authenticated;

-------------------------------------------------------------------------------
-- Remove: owner only, manual entries only
-------------------------------------------------------------------------------

-- Returns 'removed'. A real check-in is refused (P0001); no entry at all is
-- P0002.
create function public.owner_remove_attendance(p_event_id uuid, p_user_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_owner() then
    raise exception 'Only the owner can remove manual attendance' using errcode = '42501';
  end if;

  delete from public.attendance a
   where a.event_id = p_event_id
     and a.user_id = p_user_id
     and a.is_manual;
  if found then
    return 'removed';
  end if;

  if exists (select 1 from public.attendance a where a.event_id = p_event_id and a.user_id = p_user_id) then
    raise exception 'That''s a real check-in, not a manual entry' using errcode = 'P0001';
  end if;
  raise exception 'No manual entry to remove' using errcode = 'P0002';
end;
$$;

revoke execute on function public.owner_remove_attendance(uuid, uuid) from public, anon;
grant execute on function public.owner_remove_attendance(uuid, uuid) to authenticated;

-------------------------------------------------------------------------------
-- Analytics: manual entries count as check-ins, but not in check-in timing.
-- For "first time", a manual entry counts at its event's start (it was added
-- later). Otherwise the same as 20261204000000_officer_analytics.
-------------------------------------------------------------------------------

create or replace function public.officer_analytics(p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_to timestamptz := coalesce(p_to, clock_timestamp()); -- the current time, not the transaction start
  v_from timestamptz;
  v_prev_from timestamptz;
  v_month_start timestamptz;
  v_result jsonb;
begin
  if not private.is_officer() then
    raise exception 'Officers only' using errcode = '42501';
  end if;
  if p_from is not null and p_from >= v_to then
    raise exception 'The range must end after it starts' using errcode = '22023';
  end if;

  v_from := coalesce(p_from, '-infinity'::timestamptz);
  if p_from is not null then
    v_prev_from := p_from - (v_to - p_from);
  end if;
  -- Member growth starts at the range start, or the first member for all time.
  v_month_start := coalesce(p_from, (select min(created_at) from public.profiles), v_to);

  with
  ev as (
    select e.id, e.title, e.starts_at, e.category, e.cover_path, e.cover_width, e.cover_height
      from public.events e
     where e.starts_at >= v_from and e.starts_at < v_to
  ),
  -- Every check-in, marked when it's that member's first ever. A manual entry
  -- counts at its event's start, not when it was added.
  att as (
    select x.event_id, x.user_id, x.checked_in_at, x.is_manual,
           x.attended_at = min(x.attended_at) over (partition by x.user_id) as first_time
      from (
        select a.event_id, a.user_id, a.checked_in_at, a.is_manual,
               case when a.is_manual then e.starts_at else a.checked_in_at end as attended_at
          from public.attendance a
          join public.events e on e.id = a.event_id
      ) x
  ),
  ev_att as (
    select att.*, ev.starts_at
      from att join ev on ev.id = att.event_id
  ),
  per_event as (
    select ev.id, ev.title, ev.starts_at, ev.category, ev.cover_path, ev.cover_width, ev.cover_height,
           (select count(*) from ev_att x where x.event_id = ev.id)::int as checkins,
           (select count(*) from ev_att x where x.event_id = ev.id and x.first_time)::int as first_timers,
           (select count(*) from public.event_rsvps r where r.event_id = ev.id)::int as rsvps,
           (select count(*) from public.event_rsvps r
             where r.event_id = ev.id
               and exists (select 1 from public.attendance a where a.event_id = r.event_id and a.user_id = r.user_id))::int as rsvps_showed
      from ev
  ),
  people as (
    select user_id, count(*) as events from ev_att group by user_id
  ),
  timing as (
    -- Real check-ins only: a manual entry's time is when it was added.
    select extract(epoch from (checked_in_at - starts_at)) / 60 as minutes from ev_att where not is_manual
  ),
  months as (
    select m
      from generate_series(
        date_trunc('month', v_month_start at time zone 'America/Detroit'),
        date_trunc('month', (v_to - interval '1 microsecond') at time zone 'America/Detroit'), -- end is exclusive
        interval '1 month'
      ) m
  )
  select jsonb_build_object(
    'members_total', (select count(*) from public.profiles where created_at < v_to),
    'members_new', (select count(*) from public.profiles where created_at >= v_from and created_at < v_to),
    'members_before', (select count(*) from public.profiles where created_at < v_from),
    'checkins_all_time', (select count(*) from public.attendance),
    'events', coalesce((
      select jsonb_agg(to_jsonb(p) order by p.starts_at) from per_event p
    ), '[]'::jsonb),
    'by_category', coalesce((
      select jsonb_agg(jsonb_build_object('category', c.category, 'checkins', c.checkins) order by c.checkins desc, c.category)
        from (select category, sum(checkins)::int as checkins from per_event group by category) c
       where c.checkins > 0
    ), '[]'::jsonb),
    'growth', coalesce((
      select jsonb_agg(jsonb_build_object('month', to_char(months.m, 'YYYY-MM'), 'new_members', (
        select count(*) from public.profiles p
         where p.created_at >= v_from and p.created_at < v_to
           and date_trunc('month', p.created_at at time zone 'America/Detroit') = months.m
      )) order by months.m)
        from months
    ), '[]'::jsonb),
    'returning', jsonb_build_object(
      'attendees', (select count(*) from people),
      'two_plus', (select count(*) from people where events >= 2)
    ),
    'timing', jsonb_build_object(
      'before_start', (select count(*) from timing where minutes < 0),
      'min_0_10', (select count(*) from timing where minutes >= 0 and minutes < 10),
      'min_10_20', (select count(*) from timing where minutes >= 10 and minutes < 20),
      'min_20_30', (select count(*) from timing where minutes >= 20 and minutes < 30),
      'min_30_60', (select count(*) from timing where minutes >= 30 and minutes < 60),
      'min_60_plus', (select count(*) from timing where minutes >= 60),
      'median', (select round((percentile_cont(0.5) within group (order by minutes))::numeric)::int from timing),
      'p80', (select round((percentile_cont(0.8) within group (order by minutes))::numeric)::int from timing)
    ),
    'prev', case when v_prev_from is null then null else jsonb_build_object(
      'events', (select count(*) from public.events e where e.starts_at >= v_prev_from and e.starts_at < p_from),
      'checkins', (select count(*) from public.attendance a join public.events e on e.id = a.event_id
                    where e.starts_at >= v_prev_from and e.starts_at < p_from),
      'members_new', (select count(*) from public.profiles where created_at >= v_prev_from and created_at < p_from)
    ) end
  ) into v_result;

  return v_result;
end;
$$;

revoke execute on function public.officer_analytics(timestamptz, timestamptz) from public, anon;
grant execute on function public.officer_analytics(timestamptz, timestamptz) to authenticated;
