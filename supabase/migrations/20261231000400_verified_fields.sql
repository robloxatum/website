-- Two fields the database now sets or checks itself.

begin;

-- 1. A Roblox user ID is only saved after the site looked the username up with
--    Roblox. Members save the username; the ID comes from
--    public.set_verified_roblox_id, which only the site's server can call.
--    What a member's own request says about the ID is ignored, not refused, so
--    saving a profile keeps working while the site updates.
create function private.keep_verified_roblox_id()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if lower(new.roblox_username) is distinct from lower(old.roblox_username) then
      new.roblox_user_id := null;
    else
      new.roblox_user_id := old.roblox_user_id;
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function private.keep_verified_roblox_id() from public, anon, authenticated;
create trigger profiles_keep_verified_roblox_id
  before update of roblox_username, roblox_user_id on public.profiles
  for each row execute function private.keep_verified_roblox_id();

-- False when the username changed again in the meantime.
create function public.set_verified_roblox_id(p_user_id uuid, p_username text, p_roblox_user_id bigint)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  update public.profiles
     set roblox_user_id = p_roblox_user_id
   where id = p_user_id and lower(roblox_username) = lower(p_username) and deactivated_at is null;
  return found;
end;
$$;
revoke execute on function public.set_verified_roblox_id(uuid, text, bigint) from public, anon, authenticated;
grant execute on function public.set_verified_roblox_id(uuid, text, bigint) to service_role;

-- 2. events.created_by is whoever is signed in, and never changes.
create function private.set_event_creator()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.created_by := (select auth.uid());
    else
      new.created_by := old.created_by;
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function private.set_event_creator() from public, anon, authenticated;
create trigger events_set_creator
  before insert or update on public.events
  for each row execute function private.set_event_creator();

commit;
