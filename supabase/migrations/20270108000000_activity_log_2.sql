-- The owner's activity log also records: event edits (what changed, from what
-- to what), events cancelled, archived, restored or deleted, check-in opened and
-- closed, announcements published and cleared, and raffle wheels deleted. And it
-- can be filtered by who did it, besides by event and type.
--
-- As before: one row per action, written in the same transaction as what it
-- records, by the database itself, so nothing on the site can skip it. Only the
-- owner can read it and nobody can change it. No existing rows change, and the
-- site from before this keeps working (it doesn't send p_actor).

begin;

alter table private.audit_log drop constraint audit_log_action_check;
alter table private.audit_log add constraint audit_log_action_check check (action in (
  'checkin_removed', 'manual_entry_removed', 'raffle_win_skipped',
  'officer_added', 'officer_removed', 'account_deleted', 'manual_entry_added',
  'members_exported', 'attendance_exported', 'backup_exported',
  'marked_here', 'marked_left', 'mark_cleared', 'no_answers_marked_left',
  'role_changed',
  'event_edited', 'event_cancelled', 'event_archived', 'event_restored', 'event_deleted',
  'checkin_opened', 'checkin_closed',
  'announcement_published', 'announcement_cleared', 'raffle_deleted'
));

-------------------------------------------------------------------------------
-- Events
-------------------------------------------------------------------------------

create function private.log_event_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_changes jsonb;
begin
  if tg_op = 'DELETE' then
    perform private.log_action('event_deleted', old.id, null, jsonb_build_object('event', old.title, 'event_starts_at', old.starts_at));
    return null;
  end if;

  if new.state <> old.state then
    perform private.log_action(
      case new.state when 'cancelled' then 'event_cancelled' when 'archived' then 'event_archived' else 'event_restored' end, new.id);
  -- Cancelling or archiving closes check-in too: that's one action, not two.
  -- Otherwise what counts is whether people can check in, before and after.
  elsif public.checkin_is_open(new) <> public.checkin_is_open(old) then
    perform private.log_action(case when public.checkin_is_open(new) then 'checkin_opened' else 'checkin_closed' end, new.id);
  end if;

  -- Short fields with their old and new value; the description and pictures only by name.
  -- Times count by the minute: the form has no seconds, so saving it drops them.
  select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('field', c.field, 'from', c.was, 'to', c.now)) order by c.n) into v_changes
    from (values
      (1, 'title', to_jsonb(old.title), to_jsonb(new.title), old.title is distinct from new.title),
      (2, 'starts_at', to_jsonb(old.starts_at), to_jsonb(new.starts_at), date_trunc('minute', old.starts_at) is distinct from date_trunc('minute', new.starts_at)),
      (3, 'ends_at', to_jsonb(old.ends_at), to_jsonb(new.ends_at), date_trunc('minute', old.ends_at) is distinct from date_trunc('minute', new.ends_at)),
      (4, 'location', to_jsonb(old.location), to_jsonb(new.location), old.location is distinct from new.location),
      (5, 'category', to_jsonb(old.category), to_jsonb(new.category), old.category is distinct from new.category),
      (6, 'capacity', to_jsonb(old.capacity), to_jsonb(new.capacity), old.capacity is distinct from new.capacity),
      (7, 'description', null, null, old.description is distinct from new.description),
      (8, 'flyer', null, null, old.flyer_path is distinct from new.flyer_path),
      (9, 'cover', null, null, old.cover_path is distinct from new.cover_path)
    ) as c (n, field, was, now, changed)
   where c.changed;
  if v_changes is not null then
    perform private.log_action('event_edited', new.id, null, jsonb_build_object('changes', v_changes));
  end if;
  return null;
end;
$$;
revoke execute on function private.log_event_change() from public, anon, authenticated;

create trigger events_log_change
  after update or delete on public.events
  for each row execute function private.log_event_change();

-------------------------------------------------------------------------------
-- Announcements (one at a time: publishing replaces the current one)
-------------------------------------------------------------------------------

create function private.log_announcement_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    perform private.log_action('announcement_cleared', null, null, jsonb_build_object('message', old.message));
  elsif tg_op = 'INSERT' or (new.id, new.message, new.link, new.style, new.hide_after) is distinct from (old.id, old.message, old.link, old.style, old.hide_after) then
    perform private.log_action('announcement_published', null, null, jsonb_build_object('message', new.message));
  end if;
  return null;
end;
$$;
revoke execute on function private.log_announcement_change() from public, anon, authenticated;

create trigger announcements_log_change
  after insert or update or delete on public.announcements
  for each row execute function private.log_announcement_change();

-------------------------------------------------------------------------------
-- Raffle wheels: as in 20261214000000_raffle.sql, plus the log row. Nobody can
-- delete one another way (wheels that go with a deleted event are that action).
-------------------------------------------------------------------------------

create or replace function public.delete_raffle_wheel(p_wheel_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_wheel public.raffle_wheels;
begin
  if not private.is_officer() then
    raise exception 'Only officers can run raffles' using errcode = '42501';
  end if;
  -- Same lock as a draw, so a win can't land while the wheel is being deleted.
  select * into v_wheel from public.raffle_wheels w where w.id = p_wheel_id for update;
  if not found then
    raise exception 'Wheel not found' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.raffle_draws d where d.wheel_id = p_wheel_id and d.status = 'won') then
    raise exception 'This wheel has winners, so it can''t be deleted' using errcode = 'P0001';
  end if;
  delete from public.raffle_wheels where id = p_wheel_id;
  perform private.log_action('raffle_deleted', v_wheel.event_id, null, jsonb_build_object('wheel', v_wheel.name));
end;
$$;

-------------------------------------------------------------------------------
-- Reading it (the owner only)
-------------------------------------------------------------------------------

-- As in 20270103000000_activity_log_filter.sql, plus p_actor (who did it) and
-- the new details at the end.
drop function public.owner_audit_log(uuid, bigint, int, text[]);
create function public.owner_audit_log(p_event_id uuid default null, p_before bigint default null, p_limit int default 50, p_actions text[] default null, p_actor uuid default null)
returns table (
  id bigint, at timestamptz, action text, actor text, member text, uniqname text,
  reason text, wheel text, event_id uuid, event_title text, members text[], role_from text, role_to text,
  changes jsonb, message text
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
           l.details ->> 'from', l.details ->> 'to', l.details -> 'changes', l.details ->> 'message'
      from private.audit_log l
     where (p_event_id is null or l.event_id = p_event_id)
       and (p_before is null or l.id < p_before)
       and (p_actions is null or l.action = any (p_actions))
       and (p_actor is null or l.actor_id = p_actor)
     order by l.id desc
     limit least(greatest(coalesce(p_limit, 50), 1), 200);
end;
$$;
revoke execute on function public.owner_audit_log(uuid, bigint, int, text[], uuid) from public, anon;
grant execute on function public.owner_audit_log(uuid, bigint, int, text[], uuid) to authenticated;

-- What the filters can pick from: everyone who did something, and every event
-- something was done to, deleted ones included, under their latest name in the log.
create function public.owner_audit_filters()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_owner() then
    raise exception 'Only the owner can read the audit log' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'people', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.actor_id, 'name', a.name) order by a.name, a.actor_id)
        from (select distinct on (l.actor_id) l.actor_id, coalesce(l.details ->> 'actor', 'Unknown') as name
                from private.audit_log l where l.actor_id is not null order by l.actor_id, l.id desc) a), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.event_id, 'title', e.title, 'starts_at', e.starts_at) order by e.starts_at desc nulls last, e.event_id)
        from (select distinct on (l.event_id) l.event_id, coalesce(l.details ->> 'event', 'Unknown') as title, l.details ->> 'event_starts_at' as starts_at
                from private.audit_log l where l.event_id is not null order by l.event_id, l.id desc) e), '[]'::jsonb));
end;
$$;
revoke execute on function public.owner_audit_filters() from public, anon;
grant execute on function public.owner_audit_filters() to authenticated;

commit;
