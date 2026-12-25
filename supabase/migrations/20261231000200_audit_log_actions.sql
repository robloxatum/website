-- The audit log also records: officers added and removed, deleted accounts,
-- attendance added by hand, exports, and officers marking who is here or left.
-- One row per action, written in the same transaction as what it records.

begin;

alter table private.audit_log drop constraint audit_log_action_check;
alter table private.audit_log add constraint audit_log_action_check check (action in (
  'checkin_removed', 'manual_entry_removed', 'raffle_win_skipped',
  'officer_added', 'officer_removed', 'account_deleted', 'manual_entry_added',
  'members_exported', 'attendance_exported', 'backup_exported',
  'marked_here', 'marked_left', 'mark_cleared', 'no_answers_marked_left'
));

-- Adds one row, with the names as they are now. Callers check who's asking.
create function private.log_action(p_action text, p_event_id uuid default null, p_user_id uuid default null, p_details jsonb default '{}'::jsonb)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into private.audit_log (actor_id, action, event_id, user_id, details)
  values (
    (select auth.uid()), p_action, p_event_id, p_user_id,
    jsonb_strip_nulls(jsonb_build_object(
      'actor', (select p.full_name from public.profiles p where p.id = (select auth.uid())),
      'member', (select p.full_name from public.profiles p where p.id = p_user_id),
      'uniqname', (select p.uniqname from public.profiles p where p.id = p_user_id),
      'event', (select e.title from public.events e where e.id = p_event_id),
      'event_starts_at', (select e.starts_at from public.events e where e.id = p_event_id)
    )) || p_details
  )
$$;
revoke execute on function private.log_action(text, uuid, uuid, jsonb) from public, anon, authenticated, service_role;

create or replace function public.set_officer(p_user_id uuid, p_is_officer boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_was boolean;
begin
  perform pg_advisory_xact_lock(hashtext('public.set_officer'));

  if not private.is_owner() then
    raise exception 'Only owners can change officer status' using errcode = '42501';
  end if;

  select p.is_officer into v_was from public.profiles p where p.id = p_user_id;
  if not found then
    raise exception 'Member not found' using errcode = 'P0002';
  end if;

  if not p_is_officer and exists (select 1 from public.profiles where id = p_user_id and is_owner) then
    raise exception 'Owners can''t be removed as officers' using errcode = 'P0001';
  end if;

  if not p_is_officer and not exists (
    select 1 from public.profiles
     where is_officer and id <> p_user_id
  ) then
    raise exception 'You can''t remove the last officer' using errcode = 'P0001';
  end if;

  if v_was is distinct from p_is_officer then
    update public.profiles set is_officer = p_is_officer where id = p_user_id;
    perform private.log_action(case when p_is_officer then 'officer_added' else 'officer_removed' end, null, p_user_id);
  end if;
end;
$$;

create or replace function public.owner_delete_account(p_user_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_is_owner boolean;
begin
  if not private.is_owner() then
    raise exception 'Only the owner can delete an account' using errcode = '42501';
  end if;

  -- Locked, so they can't become an owner between this check and the update.
  select p.is_owner into v_is_owner from public.profiles p where p.id = p_user_id for update;
  if not found then
    raise exception 'Member not found' using errcode = 'P0002';
  end if;
  if v_is_owner then
    raise exception 'The owner''s account can''t be deleted' using errcode = 'P0001';
  end if;

  update public.profiles
     set deactivated_at = coalesce(deactivated_at, now()),
         nickname = null, roblox_username = null, roblox_user_id = null,
         is_officer = false
   where id = p_user_id;

  delete from public.event_rsvps where user_id = p_user_id;
  delete from public.push_subscriptions where user_id = p_user_id;
  delete from public.question_answers where sender_id = p_user_id;
  delete from public.event_team_members where user_id = p_user_id;
  -- Wins stay: they're the club's prize records.
  delete from public.raffle_draws where winner_user_id = p_user_id and status = 'skipped';
  update public.poll_voters set user_id = null where user_id = p_user_id;
  delete from private.checkin_failures where user_id = p_user_id;
  delete from private.roblox_lookups where user_id = p_user_id;
  delete from private.rsvp_changes where user_id = p_user_id;

  -- Sign-in off, on every device: no new sign-ins, no session refreshes. A far
  -- date, not 'infinity', which Supabase Auth can't read.
  update auth.users
     set banned_until = now() + interval '100 years',
         raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) - 'avatar_url' - 'picture'
   where id = p_user_id;
  update auth.identities
     set identity_data = identity_data - 'avatar_url' - 'picture'
   where user_id = p_user_id;
  delete from auth.sessions where user_id = p_user_id;

  perform private.log_action('account_deleted', null, p_user_id);
end;
$$;

create or replace function public.owner_add_attendance(p_event_id uuid, p_user_id uuid)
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
  perform private.log_action('manual_entry_added', p_event_id, p_user_id);
  return 'added';
end;
$$;

create or replace function public.set_event_presence(p_event_id uuid, p_user_id uuid, p_status text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_was text;
begin
  if not private.is_officer() then
    raise exception 'Only officers can mark who is here' using errcode = '42501';
  end if;
  if p_status is not null and p_status not in ('here', 'left') then
    raise exception 'Mark them here or left' using errcode = '22023';
  end if;
  if not exists (select 1 from public.attendance a where a.event_id = p_event_id and a.user_id = p_user_id) then
    raise exception 'That member isn''t checked in to this event' using errcode = 'P0002';
  end if;
  -- One change at a time, so each is compared with the one before it.
  perform private.lock_event_teams(p_event_id);
  select p.status into v_was from public.event_presence p where p.event_id = p_event_id and p.user_id = p_user_id;
  perform private.mark_presence(p_event_id, p_user_id, p_status);
  if v_was is distinct from p_status then
    perform private.log_action(
      case p_status when 'here' then 'marked_here' when 'left' then 'marked_left' else 'mark_cleared' end,
      p_event_id, p_user_id);
  end if;
end;
$$;

create or replace function public.mark_no_answer_left(p_event_id uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_name text;
  v_count integer := 0;
  v_members jsonb := '[]'::jsonb;
begin
  if not private.is_officer() then
    raise exception 'Only officers can mark who is here' using errcode = '42501';
  end if;
  perform private.lock_event_teams(p_event_id);
  for v_user, v_name in
    select a.user_id, p.full_name || ' (' || p.uniqname || ')' from public.attendance a join public.profiles p on p.id = a.user_id
     where a.event_id = p_event_id and p.deactivated_at is null
       and private.presence_state(a.event_id, a.user_id) = 'no_answer'
     order by 2, 1
  loop
    perform private.mark_presence(p_event_id, v_user, 'left');
    v_count := v_count + 1;
    v_members := v_members || to_jsonb(v_name);
  end loop;
  if v_count > 0 then
    perform private.log_action('no_answers_marked_left', p_event_id, null, jsonb_build_object('members', v_members));
  end if;
  return v_count;
end;
$$;

-- The site calls this before it sends an export, and sends nothing if it fails.
create function public.log_export(p_kind text, p_event_id uuid default null)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can export' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('members', 'attendance', 'backup') or (p_kind = 'attendance') <> (p_event_id is not null) then
    raise exception 'Unknown export' using errcode = '22023';
  end if;
  if p_event_id is not null and not exists (select 1 from public.events e where e.id = p_event_id) then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
  perform private.log_action(p_kind || '_exported', p_event_id);
end;
$$;
revoke execute on function public.log_export(text, uuid) from public, anon;
grant execute on function public.log_export(text, uuid) to authenticated;

-- Owner only. One event's rows, or everything; newest first, a page at a time
-- (p_before: the last id seen).
create function public.owner_audit_log(p_event_id uuid default null, p_before bigint default null, p_limit int default 50)
returns table (
  id bigint, at timestamptz, action text, actor text, member text, uniqname text,
  reason text, wheel text, event_id uuid, event_title text, members text[]
)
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
    select l.id, l.at, l.action, l.details ->> 'actor', l.details ->> 'member', l.details ->> 'uniqname',
           l.reason, l.details ->> 'wheel', l.event_id, l.details ->> 'event',
           case when jsonb_typeof(l.details -> 'members') = 'array' then array(select jsonb_array_elements_text(l.details -> 'members')) end
      from private.audit_log l
     where (p_event_id is null or l.event_id = p_event_id)
       and (p_before is null or l.id < p_before)
     order by l.id desc
     limit least(greatest(coalesce(p_limit, 50), 1), 200);
end;
$$;
revoke execute on function public.owner_audit_log(uuid, bigint, int) from public, anon;
grant execute on function public.owner_audit_log(uuid, bigint, int) to authenticated;

-- What the site read before this. It knows only the first three actions.
create or replace function public.owner_event_audit_log(p_event_id uuid)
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
       and l.action in ('checkin_removed', 'manual_entry_removed', 'raffle_win_skipped')
     order by l.at desc, l.id desc;
end;
$$;

commit;
