-- Attendance protection.
--
-- 1. Attendance and raffle wins can't be deleted, whatever does the deleting:
--    an event being deleted, a user being deleted in the Supabase dashboard
--    (both cascade here), the secret key, or the SQL editor. One trigger on each
--    table refuses it, and the whole deletion is undone.
-- 2. The only way to remove a real check-in is public.owner_remove_checkin():
--    owner only, with a reason. (Undoing a manual entry stays owner only, no
--    reason needed.) Officers lose their direct delete.
-- 3. Every removal is written to private.audit_log in the same transaction.
--    Nothing can change or delete the log's rows.
-- 4. Instead of deleting, an event can be cancelled (stays public, marked
--    "Cancelled"; no RSVPs or check-in) or archived (hidden from the public
--    site; officers, and members who attended, still see it). Attendance counts
--    the same either way. Events nobody attended can still be deleted.
--
-- The code deployed before this keeps working, except that an officer's Remove
-- button on a real check-in says it couldn't, and deleting an event with
-- attendance does nothing. That's the point.

-------------------------------------------------------------------------------
-- 1. Audit log
-------------------------------------------------------------------------------

-- No foreign keys, on purpose: a log row must outlive what it names. `details`
-- keeps the names, and the removed row, as they were.
create table private.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor_id uuid,            -- who did it; null: SQL without a signed-in user
  action text not null check (action in ('checkin_removed', 'manual_entry_removed', 'raffle_win_skipped')),
  event_id uuid,
  user_id uuid,             -- the member it happened to
  reason text check (char_length(reason) between 3 and 300),
  details jsonb not null default '{}'::jsonb,
  constraint audit_log_checkin_needs_reason check (action <> 'checkin_removed' or reason is not null)
);
create index audit_log_event_idx on private.audit_log (event_id, at desc);
alter table private.audit_log enable row level security;
revoke all on private.audit_log from public, anon, authenticated, service_role;

create function private.refuse_audit_log_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'The audit log can''t be changed' using errcode = 'P0001';
end;
$$;
revoke execute on function private.refuse_audit_log_change() from public, anon, authenticated;

create trigger audit_log_append_only
  before update or delete or truncate on private.audit_log
  for each statement execute function private.refuse_audit_log_change();

-------------------------------------------------------------------------------
-- 2. Attendance: only private.remove_attendance() can delete a row
-------------------------------------------------------------------------------

-- Lets one exact row through, named by a setting private.remove_attendance()
-- makes for its own transaction. The API can't make that setting, and API roles
-- have no DELETE on the table anyway.
create function private.protect_attendance()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(current_setting('robloxatum.removing_attendance', true), '')
     = old.event_id::text || '/' || old.user_id::text then
    return old;
  end if;
  raise exception 'Attendance can''t be deleted'
    using errcode = 'P0001',
          hint = 'Archive or cancel the event, or use Delete account on the officers'' member page.';
end;
$$;
revoke execute on function private.protect_attendance() from public, anon, authenticated;

create trigger attendance_protect
  before delete on public.attendance
  for each row execute function private.protect_attendance();

-- Officers' direct delete (the old Remove button) goes.
drop policy "Officers remove check-ins (manual entries: owner only)" on public.attendance;
revoke delete on public.attendance from authenticated;

-- Deletes one row and logs it. False when there's no such row. Callers check
-- who's asking.
create function private.remove_attendance(p_event_id uuid, p_user_id uuid, p_action text, p_reason text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.attendance;
begin
  perform set_config('robloxatum.removing_attendance', p_event_id::text || '/' || p_user_id::text, true);
  delete from public.attendance a
   where a.event_id = p_event_id and a.user_id = p_user_id
  returning a.* into v_row;
  perform set_config('robloxatum.removing_attendance', '', true);
  if v_row.event_id is null then
    return false;
  end if;

  insert into private.audit_log (actor_id, action, event_id, user_id, reason, details)
  select (select auth.uid()), p_action, p_event_id, p_user_id, p_reason,
         jsonb_build_object(
           'actor', (select p.full_name from public.profiles p where p.id = (select auth.uid())),
           'member', m.full_name,
           'uniqname', m.uniqname,
           'event', e.title,
           'event_starts_at', e.starts_at,
           'attendance', to_jsonb(v_row))
    from public.events e, public.profiles m
   where e.id = p_event_id and m.id = p_user_id;
  return true;
end;
$$;
revoke execute on function private.remove_attendance(uuid, uuid, text, text) from public, anon, authenticated;

-- Remove a real check-in: owner only, with a reason. A manual entry is refused
-- (P0001; owner_remove_attendance() undoes those), and no entry is P0002.
create function public.owner_remove_checkin(p_event_id uuid, p_user_id uuid, p_reason text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_reason text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
  v_manual boolean;
begin
  if not private.is_owner() then
    raise exception 'Only the owner can remove a check-in' using errcode = '42501';
  end if;
  if char_length(v_reason) not between 3 and 300 then
    raise exception 'Give a reason (3 to 300 characters)' using errcode = '22023';
  end if;

  select a.is_manual into v_manual
    from public.attendance a
   where a.event_id = p_event_id and a.user_id = p_user_id
     for update;
  if not found then
    raise exception 'Check-in not found' using errcode = 'P0002';
  end if;
  if v_manual then
    raise exception 'That''s a manual entry, not a check-in' using errcode = 'P0001';
  end if;
  perform private.remove_attendance(p_event_id, p_user_id, 'checkin_removed', v_reason);
end;
$$;
revoke execute on function public.owner_remove_checkin(uuid, uuid, text) from public, anon;
grant execute on function public.owner_remove_checkin(uuid, uuid, text) to authenticated;

-- Undo a manual entry: same rules and results as 20261219000000, now logged.
create or replace function public.owner_remove_attendance(p_event_id uuid, p_user_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_manual boolean;
begin
  if not private.is_owner() then
    raise exception 'Only the owner can remove manual attendance' using errcode = '42501';
  end if;

  select a.is_manual into v_manual
    from public.attendance a
   where a.event_id = p_event_id and a.user_id = p_user_id
     for update;
  if not found then
    raise exception 'No manual entry to remove' using errcode = 'P0002';
  end if;
  if not v_manual then
    raise exception 'That''s a real check-in, not a manual entry' using errcode = 'P0001';
  end if;
  perform private.remove_attendance(p_event_id, p_user_id, 'manual_entry_removed', null);
  return 'removed';
end;
$$;

-------------------------------------------------------------------------------
-- 3. Raffle wins: never deleted
-------------------------------------------------------------------------------

-- Skipped draws can still go (owner_delete_account() deletes a member's).
-- skip_raffle_draw() ("not here") still turns a win into a skip, only until the
-- winner is notified; that's now logged.
create function private.protect_raffle_win()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status = 'won' then
    raise exception 'Raffle wins can''t be deleted'
      using errcode = 'P0001', hint = 'Archive or cancel the event instead.';
  end if;
  return old;
end;
$$;
revoke execute on function private.protect_raffle_win() from public, anon, authenticated;

create trigger raffle_draws_protect_wins
  before delete on public.raffle_draws
  for each row execute function private.protect_raffle_win();

create function private.log_raffle_skip()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.audit_log (actor_id, action, event_id, user_id, details)
  select (select auth.uid()), 'raffle_win_skipped', w.event_id, new.winner_user_id,
         jsonb_build_object(
           'actor', (select p.full_name from public.profiles p where p.id = (select auth.uid())),
           'member', m.full_name,
           'uniqname', m.uniqname,
           'event', e.title,
           'event_starts_at', e.starts_at,
           'wheel', w.name,
           'draw', to_jsonb(old))
    from public.raffle_wheels w
    join public.events e on e.id = w.event_id
    join public.profiles m on m.id = new.winner_user_id
   where w.id = new.wheel_id;
  return null;
end;
$$;
revoke execute on function private.log_raffle_skip() from public, anon, authenticated;

create trigger raffle_draws_log_skip
  after update of status on public.raffle_draws
  for each row when (old.status = 'won' and new.status <> 'won')
  execute function private.log_raffle_skip();

-- TRUNCATE skips row triggers, so attendance and raffle_draws refuse it here.
create function private.refuse_truncate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'This table can''t be emptied' using errcode = 'P0001';
end;
$$;
revoke execute on function private.refuse_truncate() from public, anon, authenticated;
create trigger attendance_refuse_truncate
  before truncate on public.attendance
  for each statement execute function private.refuse_truncate();
create trigger raffle_draws_refuse_truncate
  before truncate on public.raffle_draws
  for each statement execute function private.refuse_truncate();

-------------------------------------------------------------------------------
-- 4. Reading the log: owner only, one event at a time
-------------------------------------------------------------------------------

create function public.owner_event_audit_log(p_event_id uuid)
returns table (id bigint, at timestamptz, action text, actor text, member text, uniqname text, reason text, wheel text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_owner() then
    raise exception 'Only the owner can read the audit log' using errcode = '42501';
  end if;
  return query
    select l.id, l.at, l.action, l.details ->> 'actor', l.details ->> 'member', l.details ->> 'uniqname', l.reason,
           l.details ->> 'wheel'
      from private.audit_log l
     where l.event_id = p_event_id
     order by l.at desc, l.id desc;
end;
$$;
revoke execute on function public.owner_event_audit_log(uuid) from public, anon;
grant execute on function public.owner_event_audit_log(uuid) to authenticated;

-------------------------------------------------------------------------------
-- 5. Cancelled and archived events
-------------------------------------------------------------------------------

-- Officers set it like any other event detail (the existing update policy).
alter table public.events
  add column state text not null default 'active'
  constraint events_state_check check (state in ('active', 'cancelled', 'archived'));
grant select (state) on public.events to anon;

-- Check-in is always closed on a cancelled or archived event.
create function private.close_inactive_event_checkin()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.state <> 'active' then
    new.checkin_open := false;
    new.checkin_reopened := false;
  end if;
  return new;
end;
$$;
revoke execute on function private.close_inactive_event_checkin() from public, anon, authenticated;

create trigger events_close_inactive_checkin
  before insert or update on public.events
  for each row execute function private.close_inactive_event_checkin();

-- Archived events: hidden from the public. Members who attended still see
-- theirs, so it stays in their attendance history.
drop policy "Anyone can read events" on public.events;
create policy "Visitors read events that aren't archived"
  on public.events for select to anon
  using (state <> 'archived');
create policy "Members read events that aren't archived, or that they attended; officers read all"
  on public.events for select to authenticated
  using (
    state <> 'archived'
    or (select private.is_officer())
    or exists (select 1 from public.attendance a where a.event_id = events.id and a.user_id = (select auth.uid()))
  );

-- No new RSVPs to a cancelled or archived event. (Undoing one still works.)
drop policy "Members RSVP for themselves until the event ends" on public.event_rsvps;
create policy "Members RSVP for themselves until the event ends"
  on public.event_rsvps for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (select private.is_umich())
    and exists (select 1 from public.events e where e.id = event_id and e.ends_at > now() and e.state = 'active')
  );

-- Same as 20261212000000, without archived events.
create or replace function public.public_past_event_counts()
returns table (event_id uuid, attendance int)
language sql
stable
security definer
set search_path = ''
as $$
  select a.event_id, count(*)::int
    from public.attendance a
    join public.events e on e.id = a.event_id
   where e.ends_at <= now()
     and e.state <> 'archived'
   group by a.event_id
  having count(*) >= 10
$$;

-------------------------------------------------------------------------------
-- 6. Analytics: a cancelled event nobody attended didn't happen
-------------------------------------------------------------------------------

create function private.event_counts(e public.events)
returns boolean
language sql
stable
set search_path = ''
as $$
  select e.state <> 'cancelled' or exists (select 1 from public.attendance a where a.event_id = e.id)
$$;
revoke execute on function private.event_counts(public.events) from public, anon, authenticated;

-- Same as 20261219000000 plus private.event_counts(e), twice. Archived events,
-- and all attendance, still count.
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
       and private.event_counts(e)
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
      'events', (select count(*) from public.events e where e.starts_at >= v_prev_from and e.starts_at < p_from
                    and private.event_counts(e)),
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
