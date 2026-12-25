-- A read-only login for the weekly backup. It can read every table, past row
-- level security, and change none.
--
-- No password here, so it can't sign in until the owner sets one by hand.
create role backup_reader with login bypassrls connection limit 3;
grant pg_read_all_data to backup_reader;
alter role backup_reader set default_transaction_read_only = on;
