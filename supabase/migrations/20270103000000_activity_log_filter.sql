-- The owner's activity log gets its own page with a filter by type, so
-- owner_audit_log() can be asked for only some actions (p_actions; null: all).
-- Otherwise the same function as in 20270101000000_club_roles.sql: the owner
-- only, newest first, the same columns. Pages from before this still work: they
-- don't send p_actions. No table, data or permission changes.

begin;

drop function public.owner_audit_log(uuid, bigint, int);
create function public.owner_audit_log(p_event_id uuid default null, p_before bigint default null, p_limit int default 50, p_actions text[] default null)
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
       and (p_actions is null or l.action = any (p_actions))
     order by l.id desc
     limit least(greatest(coalesce(p_limit, 50), 1), 200);
end;
$$;
revoke execute on function public.owner_audit_log(uuid, bigint, int, text[]) from public, anon;
grant execute on function public.owner_audit_log(uuid, bigint, int, text[]) to authenticated;

commit;
