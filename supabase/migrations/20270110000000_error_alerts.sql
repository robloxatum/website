-- Error alerts: the site emails the club when a page or action crashes.
--
-- private.site_errors has each different error once, with how often it happened and
-- when it was last emailed. It decides whether this one gets an email:
--   * a new error: straight away
--   * the same error again: at most once an hour
--   * at most 30 emails a day in all (UTC days), and at most 10 of them for errors
--     reported by browsers, so made-up reports can't use up the rest
--
-- Nothing about who hit the error is stored. The site takes out what it can
-- recognise before it gets here; email addresses, ids and everything after a
-- "?" in the page address are taken out here as well.
--
-- Anyone can send a browser report, so junk has to be kept out:
--   * 5 reports an hour from one internet address, 60 an hour in all
--   * 15 new kinds of browser error a day; any more that day share one row.
--     Browser errors are deleted 30 days after they first happened, so junk can
--     never fill the 500 places.
-- The address itself is never stored: the site sends a keyed hash of it that
-- changes every day, and it's deleted within a day.
--
-- Only the site's server (service_role) can call the functions, and nobody
-- reads the tables through the API. Nothing that exists changes.

create table private.site_errors (
  -- Same place + same message (numbers ignored) = the same error.
  key text primary key,
  source text not null check (source in ('server', 'browser')),
  message text not null check (char_length(message) <= 500),
  page text not null check (char_length(page) <= 200),
  times integer not null default 1,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  -- The last email about it, how often it had happened by then, and how many
  -- emails it got on that (UTC) day.
  emailed_at timestamptz,
  times_at_email integer not null default 0,
  emails_that_day integer not null default 0
);

create index site_errors_last_seen_at_idx on private.site_errors (last_seen_at);

alter table private.site_errors enable row level security;
revoke all on private.site_errors from public, anon, authenticated, service_role;

-- Notes an error, and answers whether to email about it now. "message" and
-- "page" come back as they were stored, so the email says no more than the table.
create function public.record_site_error(p_source text, p_message text, p_page text)
returns table (
  send_email boolean,
  message text,
  page text,
  is_new boolean,
  -- Since the last email, this one included.
  times_since_email integer,
  -- The day's last email: say in it that there won't be more today.
  last_today boolean
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  c_uuid constant text := '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
  c_email constant text := '[^\s@<>"''(),;:=/]+@[^\s@<>"''(),;:=/]+';
  v_today date := (now() at time zone 'utc')::date;
  v_message text;
  v_page text;
  v_key text;
  v_row private.site_errors;
  v_all integer;
  v_browser integer;
  v_send boolean;
begin
  if p_source is null or p_source not in ('server', 'browser') then
    raise exception 'Unknown source' using errcode = '22023';
  end if;
  v_message := left(coalesce(p_message, ''), 2000);
  v_message := regexp_replace(regexp_replace(v_message, c_email, '[email]', 'g'), c_uuid, '[id]', 'g');
  v_message := coalesce(nullif(left(btrim(v_message), 500), ''), 'No message');
  v_page := split_part(split_part(left(coalesce(p_page, ''), 2000), '?', 1), '#', 1);
  v_page := left(regexp_replace(regexp_replace(v_page, c_email, '[email]', 'g'), c_uuid, '[id]', 'g'), 200);

  -- One at a time, so two crashes at once can't both send, or pass the day's limit.
  perform pg_advisory_xact_lock(hashtextextended('site_errors', 0));

  v_key := md5(p_source || ' ' || v_page || ' ' || regexp_replace(v_message, '\d+', '#', 'g'));
  -- Never more than 500 different ones from each side, or 15 new ones a day from
  -- browsers; the rest share a row.
  if not exists (select 1 from private.site_errors e where e.key = v_key)
     and ((select count(*) from private.site_errors e where e.source = p_source) >= 500
          or (p_source = 'browser'
              and (select count(*) from private.site_errors e
                    where e.source = 'browser' and (e.first_seen_at at time zone 'utc')::date = v_today) >= 15)) then
    v_key := 'more-' || p_source;
    v_message := 'Another error (too many different ones to list)';
    v_page := '';
  end if;

  insert into private.site_errors as e (key, source, message, page)
  values (v_key, p_source, v_message, v_page)
  on conflict (key) do update
    set times = e.times + 1, message = excluded.message, last_seen_at = now()
  returning * into v_row;

  select coalesce(sum(e.emails_that_day), 0), coalesce(sum(e.emails_that_day) filter (where e.source = 'browser'), 0)
    into v_all, v_browser
    from private.site_errors e
   where (e.emailed_at at time zone 'utc')::date = v_today;

  v_send := (v_row.emailed_at is null or v_row.emailed_at <= now() - interval '1 hour')
            and v_all < 30
            and (p_source = 'server' or v_browser < 10);

  if v_send then
    update private.site_errors e
       set emails_that_day = case when (e.emailed_at at time zone 'utc')::date = v_today then e.emails_that_day + 1 else 1 end,
           emailed_at = now(),
           times_at_email = e.times
     where e.key = v_key;
  end if;

  return query select v_send, v_row.message, v_row.page, v_row.emailed_at is null,
                      v_row.times - v_row.times_at_email,
                      v_send and (v_all = 29 or (p_source = 'browser' and v_browser = 9));
end;
$$;

revoke execute on function public.record_site_error(text, text, text) from public, anon, authenticated;
grant execute on function public.record_site_error(text, text, text) to service_role;

-- How many browser reports came this hour, from each address (as a hash).
create table private.browser_report_counts (
  hour timestamptz not null,
  sender text not null check (char_length(sender) <= 64),
  reports integer not null default 1,
  primary key (hour, sender)
);

alter table private.browser_report_counts enable row level security;
revoke all on private.browser_report_counts from public, anon, authenticated, service_role;

-- A browser's report: the same answer as record_site_error(), or no row at all
-- if there have been too many. One that's refused stores nothing.
create function public.record_browser_error(p_sender text, p_message text, p_page text)
returns table (send_email boolean, message text, page text, is_new boolean, times_since_email integer, last_today boolean)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_hour timestamptz := date_trunc('hour', now());
begin
  if coalesce(p_sender, '') = '' then
    raise exception 'No sender' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('site_errors', 0));
  delete from private.browser_report_counts c where c.hour < v_hour;
  if (select coalesce(sum(c.reports), 0) from private.browser_report_counts c) >= 60
     or (select c.reports from private.browser_report_counts c where c.sender = p_sender) >= 5 then
    return;
  end if;
  insert into private.browser_report_counts as c (hour, sender) values (v_hour, p_sender)
  on conflict (hour, sender) do update set reports = c.reports + 1;
  return query select * from public.record_site_error('browser', p_message, p_page);
end;
$$;

revoke execute on function public.record_browser_error(text, text, text) from public, anon, authenticated;
grant execute on function public.record_browser_error(text, text, text) to service_role;

-- What the site's daily job deletes: errors that haven't happened for 30 days,
-- browser errors that first happened 30 days ago (if one is still happening it
-- starts again as new), and finished hours' counts. Not one emailed in the last
-- day: it counts towards the day's limit.
create function public.clear_old_site_errors()
returns integer
language sql
security definer
set search_path = ''
as $$
  delete from private.browser_report_counts where hour < date_trunc('hour', now());
  with gone as (
    delete from private.site_errors
     where (last_seen_at < now() - interval '30 days'
            or (source = 'browser' and first_seen_at < now() - interval '30 days'))
       and (emailed_at is null or emailed_at < now() - interval '1 day')
    returning 1
  )
  select count(*)::integer from gone
$$;

revoke execute on function public.clear_old_site_errors() from public, anon, authenticated;
grant execute on function public.clear_old_site_errors() to service_role;
