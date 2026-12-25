-- backup_reader reads only what a restore needs: the club's own tables, the list
-- of uploaded images, the migration history, and two sign-in tables (users and
-- identities). Not sessions, tokens or anything else.

begin;

revoke pg_read_all_data from backup_reader;

grant usage on schema public, private, storage, supabase_migrations to backup_reader;
grant select on all tables in schema public to backup_reader;
grant select on all sequences in schema public to backup_reader;
grant select on all tables in schema private to backup_reader;
grant select on all sequences in schema private to backup_reader;
grant select on supabase_migrations.schema_migrations to backup_reader;
-- The rest of storage is Supabase's own bookkeeping, which it doesn't let us grant.
grant select on storage.buckets, storage.objects to backup_reader;

-- Tables added later, too.
alter default privileges in schema public grant select on tables to backup_reader;
alter default privileges in schema public grant select on sequences to backup_reader;
alter default privileges in schema private grant select on tables to backup_reader;
alter default privileges in schema private grant select on sequences to backup_reader;

-- Supabase doesn't let us open the auth schema to another role, so the two
-- sign-in tables come through this function, one row at a time. (A view would
-- stop Supabase from changing its own tables; a function doesn't.)
create function private.backup_auth_rows(p_table text)
returns setof jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_table = 'users' then
    return query select to_jsonb(u) from auth.users u order by u.id;
  elsif p_table = 'identities' then
    return query select to_jsonb(i) from auth.identities i order by i.id;
  else
    raise exception 'Only users and identities are backed up' using errcode = '42501';
  end if;
end;
$$;
revoke execute on function private.backup_auth_rows(text) from public, anon, authenticated, service_role;
grant execute on function private.backup_auth_rows(text) to backup_reader;

commit;
