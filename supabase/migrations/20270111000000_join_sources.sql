-- Where sign-ups come from: how many new members each flyer or post brought in.
--
-- Flyer QR codes and links already carry a label (/join?src=diag-board). When a
-- new member finishes signing up, that week's count for the label goes up by one.
-- With no label, it counts as "unknown". Only counts are kept: nothing here says
-- who signed up, or when beyond the week.
--
-- Each account is counted once. For that, "finished signing up" can no longer be
-- undone or changed once it's set (nothing on the site does either).
--
-- The site as it is now keeps working: sign-ups through it count as "unknown".

create table private.join_sources (
  -- The Monday the week starts on, Ann Arbor time.
  week date not null check (extract(isodow from week) = 1),
  label text not null check (label ~ '^[a-z0-9_-]{1,48}$'),
  joined integer not null default 1 check (joined > 0),
  primary key (week, label)
);

alter table private.join_sources enable row level security;
revoke all on private.join_sources from public, anon, authenticated, service_role;

-- Once finished, always finished: otherwise a member could undo it and be counted again.
create function private.keep_onboarded_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.onboarded_at := old.onboarded_at;
  return new;
end;
$$;

create trigger keep_onboarded_at
  before update of onboarded_at on public.profiles
  for each row when (old.onboarded_at is not null)
  execute function private.keep_onboarded_at();

-- Counts a finished sign-up, whichever way it was saved. The label comes from
-- finish_sign_up() below, for this one transaction.
create function private.count_join_source()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_label text := left(coalesce(current_setting('app.join_label', true), ''), 200);
begin
  -- The same rules as the QR code page: lowercase letters, numbers, - and _, 48 at most.
  v_label := regexp_replace(lower(btrim(v_label)), '[^a-z0-9_-]+', '-', 'g');
  v_label := btrim(left(regexp_replace(v_label, '-{2,}', '-', 'g'), 48), '-');

  insert into private.join_sources as s (week, label)
  values (date_trunc('week', now() at time zone 'America/Detroit')::date, coalesce(nullif(v_label, ''), 'unknown'))
  on conflict (week, label) do update set joined = s.joined + 1;
  return null;
end;
$$;

create trigger count_join_source
  after update of onboarded_at on public.profiles
  for each row when (old.onboarded_at is null and new.onboarded_at is not null)
  execute function private.count_join_source();

revoke execute on function private.keep_onboarded_at(), private.count_join_source() from public, anon, authenticated;

-- A new member finishes signing up. Again, or for someone already signed up: nothing happens.
create function public.finish_sign_up(p_label text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.is_umich() then
    raise exception 'Sign in with your umich.edu account' using errcode = '42501';
  end if;
  perform set_config('app.join_label', left(coalesce(p_label, ''), 200), true);
  update public.profiles
     set onboarded_at = now()
   where id = auth.uid() and onboarded_at is null and deactivated_at is null;
  perform set_config('app.join_label', '', true);
end;
$$;

revoke execute on function public.finish_sign_up(text) from public, anon;
grant execute on function public.finish_sign_up(text) to authenticated;

-- For officers' Analytics: sign-ups per label, most first. A label with fewer than
-- 3 in the range is left out and only added to "other", so one sign-up can't be
-- matched to a person: officers' browsers never get the small labels.
-- Counts are kept by week, so the first and last weeks of the range are counted
-- whole. "since" is the first week with any, so the page can say when counting began.
create function public.join_source_counts(p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c_min constant integer := 3;
  v_first date := date_trunc('week', p_from at time zone 'America/Detroit')::date;
  v_last date := ((coalesce(p_to, now()) - interval '1 microsecond') at time zone 'America/Detroit')::date;
begin
  if not private.is_officer() then
    raise exception 'Officers only' using errcode = '42501';
  end if;
  return (
    with t as (
      select label, sum(joined)::integer as joined
        from private.join_sources
       where (v_first is null or week >= v_first) and week <= v_last
       group by label
    )
    select jsonb_build_object(
      'since', (select min(week) from private.join_sources),
      'sources', coalesce(
        jsonb_agg(jsonb_build_object('label', t.label, 'joined', t.joined) order by t.joined desc, t.label) filter (where t.joined >= c_min),
        '[]'::jsonb),
      'other', coalesce(sum(t.joined) filter (where t.joined < c_min), 0)
    ) from t
  );
end;
$$;

revoke execute on function public.join_source_counts(timestamptz, timestamptz) from public, anon;
grant execute on function public.join_source_counts(timestamptz, timestamptz) to authenticated;
