-- Two more roles. A Director is an officer with a title: is_officer stays the one
-- thing every permission check reads, so what officers can do doesn't change.
-- A Committee member is a member with a title: no extra access.
-- Titles are seen by the member and by officers only; nothing here is public.

begin;

alter table public.profiles add column club_title text;
alter table public.profiles
  add constraint profiles_club_title_check check (club_title in ('director', 'committee')),
  add constraint profiles_club_title_fits check (
    club_title is null
    or (deactivated_at is null and not is_owner and is_officer = (club_title = 'director'))
  );
-- (No grant: like is_officer, members can't change it on their own profile.)

-- A title goes when what it depends on does: a director who is no longer an
-- officer, a committee member who becomes one, a new owner, a deleted account.
create function private.clear_outdated_title()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.club_title is not null and (
    new.deactivated_at is not null or new.is_owner or new.is_officer <> (new.club_title = 'director')
  ) then
    new.club_title := null;
  end if;
  return new;
end;
$$;
create trigger profiles_clear_outdated_title
  before update of is_officer, is_owner, deactivated_at on public.profiles
  for each row execute function private.clear_outdated_title();
revoke execute on function private.clear_outdated_title() from public, anon, authenticated;

alter table private.audit_log drop constraint audit_log_action_check;
alter table private.audit_log add constraint audit_log_action_check check (action in (
  'checkin_removed', 'manual_entry_removed', 'raffle_win_skipped',
  'officer_added', 'officer_removed', 'account_deleted', 'manual_entry_added',
  'members_exported', 'attendance_exported', 'backup_exported',
  'marked_here', 'marked_left', 'mark_cleared', 'no_answers_marked_left',
  'role_changed'
));

-- Owner only: 'member', 'committee', 'officer' or 'director'. One row in the
-- activity log per change, with the role before and after.
create function public.set_member_role(p_user_id uuid, p_role text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles;
  v_was text;
  v_officer boolean;
begin
  -- The same lock as set_officer(), so the last-officer check can't be raced.
  perform pg_advisory_xact_lock(hashtext('public.set_officer'));

  if not private.is_owner() then
    raise exception 'Only the owner can change roles' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('member', 'committee', 'officer', 'director') then
    raise exception 'Unknown role' using errcode = '22023';
  end if;

  select * into v_profile from public.profiles p where p.id = p_user_id for update;
  if not found or v_profile.deactivated_at is not null then
    raise exception 'Member not found' using errcode = 'P0002';
  end if;
  if v_profile.is_owner then
    raise exception 'The owner''s role can''t be changed' using errcode = 'P0001';
  end if;

  v_was := coalesce(v_profile.club_title, case when v_profile.is_officer then 'officer' else 'member' end);
  if v_was = p_role then
    return;
  end if;

  v_officer := p_role in ('officer', 'director');
  if not v_officer and not exists (select 1 from public.profiles where is_officer and id <> p_user_id) then
    raise exception 'You can''t remove the last officer' using errcode = 'P0001';
  end if;

  -- Two steps: the trigger clears a title that no longer fits, then the new one is set.
  update public.profiles set is_officer = v_officer where id = p_user_id;
  update public.profiles
     set club_title = case when p_role in ('director', 'committee') then p_role end
   where id = p_user_id;

  perform private.log_action('role_changed', null, p_user_id, jsonb_build_object('from', v_was, 'to', p_role));
end;
$$;
revoke execute on function public.set_member_role(uuid, text) from public, anon;
grant execute on function public.set_member_role(uuid, text) to authenticated;

-- The log also gives the role before and after. (New columns need a new function;
-- the site reads them by name, so it works with either.)
drop function public.owner_audit_log(uuid, bigint, int);
create function public.owner_audit_log(p_event_id uuid default null, p_before bigint default null, p_limit int default 50)
returns table (
  id bigint, at timestamptz, action text, actor text, member text, uniqname text,
  reason text, wheel text, event_id uuid, event_title text, members text[], role_from text, role_to text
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
           case when jsonb_typeof(l.details -> 'members') = 'array' then array(select jsonb_array_elements_text(l.details -> 'members')) end,
           l.details ->> 'from', l.details ->> 'to'
      from private.audit_log l
     where (p_event_id is null or l.event_id = p_event_id)
       and (p_before is null or l.id < p_before)
     order by l.id desc
     limit least(greatest(coalesce(p_limit, 50), 1), 200);
end;
$$;
revoke execute on function public.owner_audit_log(uuid, bigint, int) from public, anon;
grant execute on function public.owner_audit_log(uuid, bigint, int) to authenticated;

-- Officers' member list. (Columns can only be added at the end of a view.)
create or replace view public.member_attendance
with (security_invoker = true)
as
select
  p.id,
  p.uniqname,
  p.full_name,
  p.roblox_username,
  p.is_officer,
  p.created_at,
  count(a.event_id)::int as total_attendance,
  max(a.checked_in_at) as last_checked_in_at,
  p.roblox_user_id,
  p.nickname,
  p.is_owner,
  p.deactivated_at,
  p.club_title
from public.profiles p
left join public.attendance a on a.user_id = p.id
group by p.id;

commit;
