-- An event can have a link to its recap: the club's Instagram or TikTok post.
-- Once the event is over, its page shows "See the recap". Only the link is
-- kept, no pictures. The site from before this keeps working: it ignores the column.

alter table public.events
  add column recap_url text
    constraint events_recap_url_check check (
      char_length(recap_url) <= 300
      and recap_url ~ '^https://((www\.)?instagram\.com|((www|m|vm|vt)\.)?tiktok\.com)/[^\s"''<>\\]+$');

-- Signed-out visitors read events column by column. Members already read the whole
-- row, and only officers can change it (the rules on events, as before).
grant select (recap_url) on public.events to anon;

-- The activity log: as before, plus the recap link, with its old and new value.
create or replace function private.log_event_change()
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
      (9, 'cover', null, null, old.cover_path is distinct from new.cover_path),
      (10, 'recap', to_jsonb(old.recap_url), to_jsonb(new.recap_url), old.recap_url is distinct from new.recap_url)
    ) as c (n, field, was, now, changed)
   where c.changed;
  if v_changes is not null then
    perform private.log_action('event_edited', new.id, null, jsonb_build_object('changes', v_changes));
  end if;
  return null;
end;
$$;
