-- Officers' screens hear about it at once when check-in is opened or closed, or
-- the event is extended, cancelled, archived or restored. Until now they asked
-- every 15 seconds, so another officer's screen could show "open" long after.
--
-- An EMPTY "flags" message on attendance:<event id>, the private channel these
-- screens already listen on for the count. Only officers can receive it (the
-- policy "Officers receive live attendance counts"); the screen then reads the
-- event again. Adds one function and one trigger; no table, data or
-- permission changes. Pages from before this ignore the message.

create function private.broadcast_checkin_flags()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform realtime.send('{}'::jsonb, 'flags', 'attendance:' || new.id::text, true);
  exception when others then
    -- A live-update hiccup must never block the change itself.
    raise warning 'broadcast_checkin_flags failed: %', sqlerrm;
  end;
  return null;
end;
$$;

revoke execute on function private.broadcast_checkin_flags() from public, anon, authenticated;

create trigger events_broadcast_checkin_flags
  after update on public.events
  for each row
  when (
    (old.state, old.checkin_open, old.checkin_reopened, old.checkin_reopened_until, old.ends_at)
    is distinct from
    (new.state, new.checkin_open, new.checkin_reopened, new.checkin_reopened_until, new.ends_at)
  )
  execute function private.broadcast_checkin_flags();
