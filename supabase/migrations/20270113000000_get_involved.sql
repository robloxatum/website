-- "Get involved" (/get-involved): members say which committees or roles they're
-- interested in and why. Officers see the answers, edit the list on Site content,
-- and open or close the form.
--
-- The list starts empty and the form closed: nothing shows until officers fill it in.
--
-- An answer is one row per member, theirs to change or withdraw. It's deleted when
-- they withdraw it, when their account is deleted, and a year after they last saved it.

begin;

-------------------------------------------------------------------------------
-- The committees and roles
-------------------------------------------------------------------------------
create table public.involved_roles (
  id uuid primary key default gen_random_uuid(),
  position int not null constraint involved_roles_position_check check (position >= 0),
  name text not null
    constraint involved_roles_name_check
    check (char_length(name) between 1 and 60 and name = btrim(name)
           and name !~ '[[:cntrl:]]' and name !~ '<[A-Za-z/!?]'),
  blurb text not null default ''
    constraint involved_roles_blurb_check
    check (char_length(blurb) <= 200 and blurb = btrim(blurb)
           and blurb !~ '[[:cntrl:]]' and blurb !~ '<[A-Za-z/!?]'),
  -- Taken off the list, but someone picked it: kept so officers still see what they picked.
  removed boolean not null default false
);

create table public.involved_form (
  id boolean primary key default true constraint involved_form_single check (id),
  is_open boolean not null default false
);
insert into public.involved_form default values;

-------------------------------------------------------------------------------
-- The answers
-------------------------------------------------------------------------------
create table public.involved_answers (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  -- Several lines are fine, other control characters aren't.
  why text not null default ''
    constraint involved_answers_why_check
    check (char_length(why) <= 500 and why = btrim(why, E' \n') and translate(why, E'\n', '') !~ '[[:cntrl:]]'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.involved_picks (
  user_id uuid not null references public.involved_answers (user_id) on delete cascade,
  role_id uuid not null references public.involved_roles (id),
  primary key (user_id, role_id)
);
create index involved_picks_role_idx on public.involved_picks (role_id);

-------------------------------------------------------------------------------
-- Who can do what. Writing goes through the functions below, except opening and
-- closing the form and withdrawing an answer.
-------------------------------------------------------------------------------
alter table public.involved_roles enable row level security;
alter table public.involved_form enable row level security;
alter table public.involved_answers enable row level security;
alter table public.involved_picks enable row level security;
revoke all on public.involved_roles, public.involved_form, public.involved_answers, public.involved_picks from anon, authenticated;

grant select on public.involved_roles, public.involved_form to anon, authenticated;
grant update (is_open) on public.involved_form to authenticated;
grant select, delete on public.involved_answers to authenticated;
grant select on public.involved_picks to authenticated;

create policy "Anyone reads the list; officers read removed ones too"
  on public.involved_roles for select to anon, authenticated
  using (not removed or (select private.is_officer()));

create policy "Anyone reads whether the form is open"
  on public.involved_form for select to anon, authenticated using (true);
create policy "Officers open and close the form"
  on public.involved_form for update to authenticated
  using ((select private.is_officer()))
  with check ((select private.is_officer()));

create policy "Members read their own answer; officers read all"
  on public.involved_answers for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_officer()));
create policy "Members withdraw their own answer"
  on public.involved_answers for delete to authenticated
  using (user_id = (select auth.uid()));
create policy "Members read their own picks; officers read all"
  on public.involved_picks for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_officer()));

-------------------------------------------------------------------------------
-- The owner's activity log: who opened and closed the form.
-------------------------------------------------------------------------------
alter table private.audit_log drop constraint audit_log_action_check;
alter table private.audit_log add constraint audit_log_action_check check (action in (
  'checkin_removed', 'manual_entry_removed', 'raffle_win_skipped',
  'officer_added', 'officer_removed', 'account_deleted', 'manual_entry_added',
  'members_exported', 'attendance_exported', 'backup_exported',
  'marked_here', 'marked_left', 'mark_cleared', 'no_answers_marked_left',
  'role_changed',
  'event_edited', 'event_cancelled', 'event_archived', 'event_restored', 'event_deleted',
  'checkin_opened', 'checkin_closed',
  'announcement_published', 'announcement_cleared', 'raffle_deleted',
  'involved_opened', 'involved_closed'
));

create function private.log_involved_form()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.log_action(case when new.is_open then 'involved_opened' else 'involved_closed' end, null);
  return null;
end;
$$;
revoke execute on function private.log_involved_form() from public, anon, authenticated;

create trigger involved_form_log_change
  after update of is_open on public.involved_form
  for each row when (new.is_open is distinct from old.is_open)
  execute function private.log_involved_form();

-------------------------------------------------------------------------------
-- Officers: saving the list on Site content, like the other sections there.
-------------------------------------------------------------------------------
alter table public.site_content_edits drop constraint site_content_edits_section_check;
alter table public.site_content_edits add constraint site_content_edits_section_check
  check (section in ('links', 'join', 'featured', 'about', 'involved'));
create trigger involved_roles_record_edit after insert or update or delete on public.involved_roles
  for each row execute function private.record_content_edit('involved');

-- p_roles: [{id, name, blurb}, ...] in order; no id for a new one. Renaming one
-- keeps the answers that picked it. One that's left out is deleted, or only
-- hidden if someone picked it.
create function public.save_involved_roles(p_expected timestamptz, p_roles jsonb)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Officers only' using errcode = '42501';
  end if;
  if jsonb_typeof(p_roles) is distinct from 'array' or jsonb_array_length(p_roles) > 20 then
    raise exception 'Up to 20 committees and roles' using errcode = '22023';
  end if;
  perform private.check_content_version('involved', p_expected);
  -- Nobody picks one while it's being taken off.
  perform 1 from public.involved_roles order by id for update;

  if (select count(distinct lower(r ->> 'name')) from jsonb_array_elements(p_roles) r) <> jsonb_array_length(p_roles) then
    raise exception 'Each needs its own name' using errcode = '22023';
  end if;
  if (select count(r ->> 'id') from jsonb_array_elements(p_roles) r)
     <> (select count(*) from public.involved_roles w where not w.removed
           and w.id in (select (r ->> 'id')::uuid from jsonb_array_elements(p_roles) r)) then
    raise exception 'Unknown committee or role' using errcode = '22023';
  end if;

  delete from public.involved_roles w
   where w.id not in (select (r ->> 'id')::uuid from jsonb_array_elements(p_roles) r where r ->> 'id' is not null)
     and not exists (select 1 from public.involved_picks k where k.role_id = w.id);
  update public.involved_roles w set removed = true
   where not w.removed
     and w.id not in (select (r ->> 'id')::uuid from jsonb_array_elements(p_roles) r where r ->> 'id' is not null);

  update public.involved_roles w
     set position = (e.n - 1)::int, name = e.v ->> 'name', blurb = coalesce(e.v ->> 'blurb', '')
    from jsonb_array_elements(p_roles) with ordinality as e (v, n)
   where w.id = (e.v ->> 'id')::uuid;
  insert into public.involved_roles (position, name, blurb)
  select (e.n - 1)::int, e.v ->> 'name', coalesce(e.v ->> 'blurb', '')
    from jsonb_array_elements(p_roles) with ordinality as e (v, n)
   where e.v ->> 'id' is null;

  return (select s.updated_at from public.site_content_edits s where s.section = 'involved');
end;
$$;

-------------------------------------------------------------------------------
-- Members: saving their answer, new or changed, while the form is open.
-- Raises form_closed, or roles_changed if one they picked is no longer on the list.
-------------------------------------------------------------------------------
create function public.save_involved_answer(p_roles uuid[], p_why text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_roles uuid[] := array(select distinct r from unnest(p_roles) r where r is not null);
begin
  if v_uid is null or not private.is_umich() then
    raise exception 'Sign in with your umich.edu account' using errcode = '42501';
  end if;
  if not (select f.is_open from public.involved_form f for share) then
    raise exception 'form_closed' using errcode = 'P0001';
  end if;
  if cardinality(v_roles) = 0 then
    raise exception 'Pick at least one' using errcode = '22023';
  end if;
  perform 1 from public.involved_roles w where w.id = any (v_roles) order by w.id for share;
  if (select count(*) from public.involved_roles w where w.id = any (v_roles) and not w.removed) <> cardinality(v_roles) then
    raise exception 'roles_changed' using errcode = 'P0001';
  end if;

  insert into public.involved_answers as a (user_id, why)
  values (v_uid, btrim(replace(coalesce(p_why, ''), E'\r\n', E'\n'), E' \n'))
  on conflict (user_id) do update set why = excluded.why, updated_at = now();
  delete from public.involved_picks where user_id = v_uid;
  insert into public.involved_picks (user_id, role_id) select v_uid, unnest(v_roles);
end;
$$;

revoke execute on function public.save_involved_roles(timestamptz, jsonb), public.save_involved_answer(uuid[], text) from public, anon;
grant execute on function public.save_involved_roles(timestamptz, jsonb), public.save_involved_answer(uuid[], text) to authenticated;

-------------------------------------------------------------------------------
-- Deleting answers: with the account, and a year after they were last saved.
-------------------------------------------------------------------------------
create function private.delete_involved_answer()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.involved_answers where user_id = new.id;
  return null;
end;
$$;
revoke execute on function private.delete_involved_answer() from public, anon, authenticated;

-- owner_delete_account() sets deactivated_at.
create trigger delete_involved_answer
  after update of deactivated_at on public.profiles
  for each row when (new.deactivated_at is not null)
  execute function private.delete_involved_answer();

select cron.schedule('delete-old-involved-answers', '27 9 * * *', $$delete from public.involved_answers where updated_at < now() - interval '1 year'$$);

commit;
