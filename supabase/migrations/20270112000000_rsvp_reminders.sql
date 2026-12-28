-- Reminders for people who RSVP'd: the day before and an hour before.
-- They get these instead of the daily reminder, which everyone else keeps.
--
-- Every 5 minutes the database looks whether an event is due one. Only then does
-- it call the site, which sends the notifications. Vercel's free schedule runs once
-- a day, too rarely for "an hour before".
--
-- The call carries a code that works once, for 10 minutes. The site hands it back
-- to claim_rsvp_reminders(), so nobody else can set reminders off and there's no
-- password to keep.
--
-- Nothing is called until the site's address is filled in, once the code that
-- answers is live:
--   update private.reminder_settings set site_url = 'https://robloxatum.vercel.app';
-- Set it to null to stop. Test databases never have one, so they never call the site.

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

create table private.reminder_settings (
  only_row boolean primary key default true check (only_row),
  site_url text check (site_url ~ '^https://[a-z0-9.-]+$')
);
insert into private.reminder_settings default values;

create table private.reminder_calls (
  code uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now()
);

-- Which reminders went out, and for which start time: an event moved to another
-- day gets them again, one moved by a few hours doesn't. Server only.
create table public.rsvp_reminders_sent (
  event_id uuid not null references public.events (id) on delete cascade,
  kind text not null check (kind in ('day', 'hour')),
  starts_at timestamptz not null,
  sent_at timestamptz not null default now(),
  primary key (event_id, kind)
);

alter table private.reminder_settings enable row level security;
alter table private.reminder_calls enable row level security;
alter table public.rsvp_reminders_sent enable row level security;
revoke all on private.reminder_settings, private.reminder_calls from public, anon, authenticated, service_role;
revoke all on public.rsvp_reminders_sent from public, anon, authenticated;

-- Due now. If the site was down when one was due, it can still go out up to 20 hours
-- (the day before) or 15 minutes (the hour before) ahead of the start.
create function private.due_rsvp_reminders()
returns table (event_id uuid, kind text, starts_at timestamptz)
language sql
stable
set search_path = ''
as $$
  select e.id, k.kind, e.starts_at
    from public.events e
   cross join (values ('day', interval '24 hours', interval '20 hours'),
                      ('hour', interval '60 minutes', interval '15 minutes')) as k (kind, first, last)
   where e.state = 'active' -- not cancelled or archived
     and e.starts_at <= now() + k.first
     and e.starts_at > now() + k.last
     and not exists (
       select 1 from public.rsvp_reminders_sent s
        where s.event_id = e.id and s.kind = k.kind
          and s.starts_at > e.starts_at - interval '12 hours' and s.starts_at < e.starts_at + interval '12 hours')
$$;

-- Every 5 minutes: calls the site if something is due.
create function private.call_for_rsvp_reminders()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_site text := (select s.site_url from private.reminder_settings s);
  v_code uuid;
begin
  delete from private.reminder_calls where created_at < now() - interval '10 minutes';
  if v_site is null or not exists (select 1 from private.due_rsvp_reminders()) then
    return;
  end if;
  insert into private.reminder_calls default values returning code into v_code;
  perform net.http_post(
    url := v_site || '/api/cron/rsvp-reminders',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_code),
    timeout_milliseconds := 20000
  );
end;
$$;

-- The site, answering a call: marks what's due as sent and says what to send, so
-- two calls at once can't both send. Null: the code is wrong, used or too old.
create function public.claim_rsvp_reminders(p_code uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_due jsonb;
begin
  delete from private.reminder_calls where code = p_code and created_at > now() - interval '10 minutes';
  if not found then
    return null;
  end if;
  with claimed as (
    insert into public.rsvp_reminders_sent as s (event_id, kind, starts_at)
    select d.event_id, d.kind, d.starts_at from private.due_rsvp_reminders() d
    on conflict (event_id, kind) do update
      set starts_at = excluded.starts_at, sent_at = now()
      where s.starts_at <= excluded.starts_at - interval '12 hours' or s.starts_at >= excluded.starts_at + interval '12 hours'
    returning s.event_id, s.kind
  )
  select jsonb_agg(jsonb_build_object('event_id', c.event_id, 'kind', c.kind)) into v_due from claimed c;
  return coalesce(v_due, '[]'::jsonb);
end;
$$;

revoke execute on function private.due_rsvp_reminders(), private.call_for_rsvp_reminders() from public, anon, authenticated, service_role;
revoke execute on function public.claim_rsvp_reminders(uuid) from public, anon, authenticated;
grant execute on function public.claim_rsvp_reminders(uuid) to service_role;

select cron.schedule('rsvp-reminders', '*/5 * * * *', 'select private.call_for_rsvp_reminders()');
-- The schedule notes every run and never tidies up by itself: keep a week.
select cron.schedule('tidy-schedule-history', '17 9 * * *', $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$);
