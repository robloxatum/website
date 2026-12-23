-- Two things:
--
-- 1. "Delete my account" (profile page): public.delete_my_account() deletes
--    the caller's sign-in account, and everything about them goes with it.
-- 2. RSVP rate limit: at most 20 RSVP changes per member per 10 minutes.
--
-- The code deployed before this keeps working: nothing it calls changes.
--
-- WHAT DELETING AN ACCOUNT DOES (the same however the auth.users row is
-- deleted: here, or by hand in the Supabase dashboard)
--   deleted   profile, RSVPs, check-ins (and with them team spots), raffle
--             draws they won or were skipped in, push devices, live-question
--             answers (new: they used to stay, without a sender), wrong-code,
--             Roblox-lookup and RSVP-change times, sessions and identities.
--   unlinked  poll_voters: the row stays with no member, so a poll's "N
--             voted" still matches its votes (which never had a voter).
--             Things an officer made (events, wheels, polls, questions, manual
--             attendance entries for others) stay, without their name.

-------------------------------------------------------------------------------
-- 1a. Answers go with the account
-------------------------------------------------------------------------------

alter table public.question_answers drop constraint question_answers_sender_id_fkey;
alter table public.question_answers add constraint question_answers_sender_id_fkey
  foreign key (sender_id) references public.profiles (id) on delete cascade;

-------------------------------------------------------------------------------
-- 1b. Delete my account
-------------------------------------------------------------------------------

-- Takes no arguments: it can only ever delete the caller. Owners are refused,
-- so the club can't lose its owner (who is always an officer too) this way.
create function public.delete_my_account()
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_is_owner boolean;
begin
  if v_uid is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;

  -- Locked, so they can't become the owner between this check and the delete.
  select p.is_owner into v_is_owner from public.profiles p where p.id = v_uid for update;
  if v_is_owner then
    raise exception 'The owner can''t delete their account here' using errcode = 'P0001';
  end if;

  -- Supabase Auth's own records that don't go with the user: its log (which
  -- has their email) and unfinished sign-ins.
  delete from auth.audit_log_entries where payload ->> 'actor_id' = v_uid::text;
  delete from auth.flow_state where user_id = v_uid;

  -- Everything else goes, or is unlinked, through foreign keys (see the top).
  delete from auth.users where id = v_uid;
end;
$$;

revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-------------------------------------------------------------------------------
-- 2. RSVP rate limit
-------------------------------------------------------------------------------

-- When a member changed an RSVP (not which event). Not exposed through the
-- API. Times older than 10 minutes go at the member's next change.
create table private.rsvp_changes (
  user_id uuid not null references auth.users (id) on delete cascade,
  changed_at timestamptz not null default now()
);
create index rsvp_changes_user_idx on private.rsvp_changes (user_id, changed_at);
alter table private.rsvp_changes enable row level security;
revoke all on private.rsvp_changes from public, anon, authenticated;

create function private.limit_rsvp_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_max constant int := 20;
  c_window constant interval := interval '10 minutes';
  v_uid uuid := (select auth.uid());
begin
  -- Only a member's own taps count. Not cascades (an event or an account being
  -- deleted runs this inside another trigger), and not SQL without a member.
  if v_uid is not null and pg_trigger_depth() = 1 then
    -- One change at a time per member, so a parallel burst can't slip past.
    perform pg_advisory_xact_lock(hashtextextended('rsvp_changes:' || v_uid::text, 0));
    delete from private.rsvp_changes where user_id = v_uid and changed_at <= now() - c_window;
    if (select count(*) from private.rsvp_changes where user_id = v_uid) >= c_max then
      raise exception 'rate_limited' using errcode = 'P0001';
    end if;
    insert into private.rsvp_changes (user_id) values (v_uid);
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

revoke execute on function private.limit_rsvp_changes() from public, anon, authenticated;

create trigger event_rsvps_limit_changes
  before insert or delete on public.event_rsvps
  for each row execute function private.limit_rsvp_changes();
