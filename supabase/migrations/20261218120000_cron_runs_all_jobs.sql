-- Migration: every cron job records its runs, a run that did no work on
-- purpose is recorded as skipped, and only the server's roles hold privileges
-- on the run records
-- Date: 2026-12-18
--
-- Purpose: public.cron_runs holds one row per run of a cron job. This file
-- leaves it in this state:
--   job_name  one of 'summarize', 'extract-facts', 'prune-household-invites'
--             (the last is the job that deletes expired household invites and
--             old per-network request rows);
--   status    one of 'success', 'partial', 'failed', 'skipped' ('skipped' is a
--             run that passed the cron secret and did no work on purpose, for
--             example because the AI memory switch is off, so the monitoring
--             screen tells a job that runs and does nothing apart from a job
--             that does not run at all);
--   privileges  PUBLIC, anon and authenticated hold none, at table or column
--             level; postgres and service_role keep the privileges they hold.
--             The application reads and writes this table only through the
--             service-role client.
-- Columns, indexes and row level security are not changed.
--
-- The opening DO block checks the state before anything changes: each of the
-- two checks must exist under its name with either the definition this file
-- replaces or the one it writes. Any other definition, or a missing check,
-- stops the file before it changes anything: then look at what changed the
-- table; do not widen this file to make it pass.
--
-- Each check is then dropped and added again under the same name, inside one
-- transaction. Adding a check reads every existing row; rows written under
-- either definition the opening block accepts pass.
--
-- The closing DO block checks the end state and rolls the whole file back if
-- it does not hold: both checks by definition, no other check on either
-- column, row level security on, no table or column privilege for PUBLIC,
-- anon or authenticated, and service_role holding exactly its table
-- privileges, none with grant option.
--
-- Running it again: the opening block accepts the definitions this file
-- wrote, both checks are dropped and added again, the revokes change nothing,
-- and the closing block passes.
--
-- Order: code that writes the new job name or the new status (the prune cron
-- route, and the memory cron routes on a skipped or unconfigured run) fails
-- only its own cron_runs insert against a database without this file: the
-- job's work and its answer are unchanged, and the failed insert is logged.
-- Apply this file to a database before that code is deployed against it, so
-- no run goes unrecorded. Whether it is applied is live state.
--
-- To reverse it (after the code that writes the new values is reverted and
-- deployed everywhere this database is used; the delete removes the run
-- records that the old checks do not allow, and nothing else). It restores
-- the checks only: the application needs no privilege for PUBLIC, anon or
-- authenticated, so none is given back.
--   begin;
--   delete from public.cron_runs
--    where job_name = 'prune-household-invites' or status = 'skipped';
--   alter table public.cron_runs drop constraint cron_runs_job_name_check;
--   alter table public.cron_runs add constraint cron_runs_job_name_check
--     check (job_name in ('summarize', 'extract-facts'));
--   alter table public.cron_runs drop constraint cron_runs_status_check;
--   alter table public.cron_runs add constraint cron_runs_status_check
--     check (status in ('success', 'partial', 'failed'));
--   commit;

begin;

set local lock_timeout = '5s';
set local search_path = '';

-- The state before any change: each check holds the definition this file
-- replaces or the one it writes.
do $$
declare
  v_table regclass := 'public.cron_runs'::regclass;
  v_job text;
  v_status text;
begin
  select pg_get_constraintdef(k.oid) into v_job
    from pg_constraint k
   where k.conrelid = v_table
     and k.conname = 'cron_runs_job_name_check'
     and k.contype = 'c';
  if v_job is null or v_job not in (
    'CHECK ((job_name = ANY (ARRAY[''summarize''::text, ''extract-facts''::text])))',
    'CHECK ((job_name = ANY (ARRAY[''summarize''::text, ''extract-facts''::text, ''prune-household-invites''::text])))'
  ) then
    raise exception 'public.cron_runs: job name check is not one this file expects: %', coalesce(v_job, 'none');
  end if;

  select pg_get_constraintdef(k.oid) into v_status
    from pg_constraint k
   where k.conrelid = v_table
     and k.conname = 'cron_runs_status_check'
     and k.contype = 'c';
  if v_status is null or v_status not in (
    'CHECK ((status = ANY (ARRAY[''success''::text, ''partial''::text, ''failed''::text])))',
    'CHECK ((status = ANY (ARRAY[''success''::text, ''partial''::text, ''failed''::text, ''skipped''::text])))'
  ) then
    raise exception 'public.cron_runs: status check is not one this file expects: %', coalesce(v_status, 'none');
  end if;
end
$$;

alter table public.cron_runs drop constraint cron_runs_job_name_check;
alter table public.cron_runs add constraint cron_runs_job_name_check
  check (job_name in ('summarize', 'extract-facts', 'prune-household-invites'));

alter table public.cron_runs drop constraint cron_runs_status_check;
alter table public.cron_runs add constraint cron_runs_status_check
  check (status in ('success', 'partial', 'failed', 'skipped'));

revoke all on table public.cron_runs from public, anon, authenticated;

do $$
declare
  v_table regclass := 'public.cron_runs'::regclass;
  v_job text;
  v_status text;
  v_checks text;
  v_found text;
  v_service text[];
  v_expected text[] := array[
    'DELETE', 'INSERT', 'REFERENCES', 'SELECT', 'TRIGGER', 'TRUNCATE', 'UPDATE'
  ];
begin
  -- MAINTAIN exists only where the server is PostgreSQL 17 or later.
  if current_setting('server_version_num')::integer >= 170000 then
    v_expected := array[
      'DELETE', 'INSERT', 'MAINTAIN', 'REFERENCES', 'SELECT', 'TRIGGER', 'TRUNCATE', 'UPDATE'
    ];
  end if;

  -- 1. The two checks, by definition, each validated.
  select pg_get_constraintdef(k.oid) into v_job
    from pg_constraint k
   where k.conrelid = v_table
     and k.conname = 'cron_runs_job_name_check'
     and k.contype = 'c'
     and k.convalidated;
  if v_job is distinct from
     'CHECK ((job_name = ANY (ARRAY[''summarize''::text, ''extract-facts''::text, ''prune-household-invites''::text])))'
  then
    raise exception 'public.cron_runs: unexpected job name check: %', coalesce(v_job, 'none');
  end if;

  select pg_get_constraintdef(k.oid) into v_status
    from pg_constraint k
   where k.conrelid = v_table
     and k.conname = 'cron_runs_status_check'
     and k.contype = 'c'
     and k.convalidated;
  if v_status is distinct from
     'CHECK ((status = ANY (ARRAY[''success''::text, ''partial''::text, ''failed''::text, ''skipped''::text])))'
  then
    raise exception 'public.cron_runs: unexpected status check: %', coalesce(v_status, 'none');
  end if;

  -- 2. No other check names either column, so neither value is refused by a
  --    check this file does not know about.
  select string_agg(k.conname, ', ' order by k.conname) into v_checks
    from pg_constraint k
   where k.conrelid = v_table
     and k.contype = 'c'
     and k.conname not in ('cron_runs_job_name_check', 'cron_runs_status_check')
     and exists (
       select 1
         from unnest(k.conkey) as c(attnum)
         join pg_attribute a on a.attrelid = v_table and a.attnum = c.attnum
        where a.attname in ('job_name', 'status')
     );
  if v_checks is not null then
    raise exception 'public.cron_runs: other checks name job_name or status: %', v_checks;
  end if;

  -- 3. Row level security is still on.
  if (select c.relrowsecurity from pg_class c where c.oid = v_table) is distinct from true then
    raise exception 'public.cron_runs: row level security is not enabled';
  end if;

  -- 4. The table's ACL, item by item, grant option included: no item for
  --    PUBLIC (grantee 0), anon or authenticated.
  select string_agg(
           format('%s/%s/%s',
                  case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end,
                  a.privilege_type, a.is_grantable),
           ', ' order by a.grantee, a.privilege_type)
    into v_found
    from pg_class c,
         lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
   where c.oid = v_table
     and (a.grantee = 0
          or a.grantee = 'anon'::regrole::oid
          or a.grantee = 'authenticated'::regrole::oid);
  if v_found is not null then
    raise exception 'public.cron_runs: client roles hold table privileges: %', v_found;
  end if;

  -- 5. No column privilege for anon or authenticated either.
  if has_any_column_privilege('anon', v_table, 'SELECT,INSERT,UPDATE,REFERENCES')
     or has_any_column_privilege('authenticated', v_table, 'SELECT,INSERT,UPDATE,REFERENCES') then
    raise exception 'public.cron_runs: anon or authenticated holds a column privilege';
  end if;

  -- 6. service_role holds exactly its table privileges, none with grant
  --    option.
  select array_agg(a.privilege_type::text order by a.privilege_type::text)
    into v_service
    from pg_class c,
         lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
   where c.oid = v_table
     and a.grantee = 'service_role'::regrole::oid
     and not a.is_grantable;
  if v_service is distinct from v_expected then
    raise exception 'public.cron_runs: service_role privileges are not %: %',
      v_expected, coalesce(v_service::text, 'none');
  end if;
  if exists (
    select 1
      from pg_class c,
           lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
     where c.oid = v_table
       and a.grantee = 'service_role'::regrole::oid
       and a.is_grantable
  ) then
    raise exception 'public.cron_runs: service_role holds a privilege with grant option';
  end if;
end
$$;

commit;
