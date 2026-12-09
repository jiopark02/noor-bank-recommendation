-- Migration: the state a user lives in, on public.users
-- Date: 2026-12-09
--
-- Purpose: one nullable column, residence_state, holding the two-letter code
-- of the state the user lives in. The deposit account evaluation hands it to
-- the finance engine, which decides from it which products are available to
-- the user. A null means the user has not said, and the evaluation then
-- answers that the state is missing instead of guessing one. The account
-- export reads this column too, and hands it to the user as part of their
-- data.
--
-- The value: two ASCII capital letters, nothing before or after them, which is
-- exactly the form the engine accepts (users_residence_state_format). The
-- check does not hold the value to a list of real states: the engine does not
-- either, and a list kept here could drift from the one the application
-- offers. The application holds the same pattern.
--
-- Access: this file changes no privilege and no policy on public.users. The
-- table keeps the access it already has: anon and authenticated hold SELECT
-- and no write privilege, and the one policy lets a signed-in user read their
-- own row. A signed-in user can therefore read their own residence_state with
-- the browser key, and no client role can write it. The closing DO block
-- checks that this is the state of the table, and rolls the file back if it
-- is not: then look at what changed the table's access; do not widen this
-- file to make it pass.
--
-- Every object in this file is named with its schema, and search_path is
-- emptied for the transaction, so the policy condition prints with its
-- schema whatever the session's own search_path is.
--
-- Running it again: the column is kept with its values, the check is dropped
-- and added again (which re-checks every row), and the DO block passes.
--
-- Order: the account export reads this column for every user, whatever the
-- evaluation's switch says, and an export that names a column the table lacks
-- fails. So this file is applied before code that reads the column is
-- deployed to any environment, and removed only after that code is reverted
-- and the reverted code is deployed.
--
-- To reverse it (only after the code that reads the column, the account
-- export included, is reverted and the reverted code is deployed to every
-- environment that uses this database; this deletes every stored state):
--   alter table public.users drop constraint if exists users_residence_state_format;
--   alter table public.users drop column if exists residence_state;

begin;

set local lock_timeout = '5s';
set local search_path = '';

alter table public.users add column if not exists residence_state text;

alter table public.users drop constraint if exists users_residence_state_format;
alter table public.users add constraint users_residence_state_format
  check (residence_state ~ '^[A-Z]{2}$');

do $$
declare
  v_users regclass := 'public.users'::regclass;
  v_expected_qual constant text := '(auth.uid() = id)';
  -- The check as pg_get_constraintdef writes it.
  v_check_expected constant text :=
    'CHECK ((residence_state ~ ''^[A-Z]{2}$''::text))';
  v_denied text[] := array[
    'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'
  ];
  v_role text;
  v_found text;
  v_type text;
  v_not_null boolean;
  v_has_default boolean;
  v_check_def text;
  v_rls boolean;
  v_policy_count integer;
  v_matching integer;
begin
  -- MAINTAIN is checked only where the server is PostgreSQL 17 or later.
  if current_setting('server_version_num')::integer >= 170000 then
    v_denied := array_append(v_denied, 'MAINTAIN');
  end if;

  -- 1. The column: text, nullable, no default.
  select format_type(a.atttypid, a.atttypmod), a.attnotnull, a.atthasdef
    into v_type, v_not_null, v_has_default
    from pg_attribute a
   where a.attrelid = v_users
     and a.attname = 'residence_state'
     and not a.attisdropped;
  if v_type is null then
    raise exception 'public.users: residence_state does not exist';
  end if;
  if v_type <> 'text' or v_not_null or v_has_default then
    raise exception
      'public.users: residence_state is not a nullable text column without a default (type %, not null %, default %)',
      v_type, v_not_null, v_has_default;
  end if;

  -- 2. The format check, compared by its definition, and validated.
  select pg_get_constraintdef(k.oid) into v_check_def
    from pg_constraint k
   where k.conrelid = v_users
     and k.contype = 'c'
     and k.conname = 'users_residence_state_format'
     and k.convalidated;
  if v_check_def is distinct from v_check_expected then
    raise exception
      'public.users: the residence_state check is not the expected one, found: %',
      coalesce(v_check_def, 'none');
  end if;

  -- 3. No client role can write the table, at table or column level.
  foreach v_role in array array['anon', 'authenticated'] loop
    select string_agg(p.privilege, ', ')
      into v_found
      from unnest(v_denied) as p(privilege)
     where has_table_privilege(v_role, v_users, p.privilege);
    if v_found is not null then
      raise exception 'public.users: % holds table privileges: %', v_role, v_found;
    end if;
    if has_any_column_privilege(v_role, v_users, 'INSERT,UPDATE,REFERENCES') then
      raise exception 'public.users: % holds column write privileges', v_role;
    end if;
  end loop;

  -- 4. The new column carries no explicit ACL entry for PUBLIC, anon or
  --    authenticated.
  if exists (
    select 1
      from pg_attribute a,
           lateral aclexplode(a.attacl) x
     where a.attrelid = v_users
       and a.attname = 'residence_state'
       and x.grantee in (0::oid, 'anon'::regrole::oid, 'authenticated'::regrole::oid)
  ) then
    raise exception
      'public.users: residence_state carries a column ACL entry for PUBLIC, anon or authenticated';
  end if;

  -- 5. RLS on, and exactly one policy: for SELECT, permissive, with the
  --    condition (auth.uid() = id) and no with check.
  select c.relrowsecurity into v_rls from pg_class c where c.oid = v_users;
  if v_rls is distinct from true then
    raise exception 'public.users: row level security is not enabled';
  end if;
  select count(*),
         count(*) filter (
           where p.polcmd = 'r'
             and p.polpermissive
             and pg_get_expr(p.polqual, p.polrelid) = v_expected_qual
             and p.polwithcheck is null
         ),
         string_agg(
           format('%s/%s/%s/%s', p.polname, p.polcmd, p.polpermissive,
                  coalesce(pg_get_expr(p.polqual, p.polrelid), '(none)')),
           ', ' order by p.polname
         )
    into v_policy_count, v_matching, v_found
    from pg_policy p
   where p.polrelid = v_users;
  if v_policy_count <> 1 or v_matching <> 1 then
    raise exception
      'public.users: expected exactly one policy, for SELECT, permissive, with the condition % and no with check, found %',
      v_expected_qual, coalesce(v_found, 'no policy');
  end if;

  -- 6. service_role reads the table.
  if not has_table_privilege('service_role', v_users, 'SELECT') then
    raise exception 'public.users: service_role lacks SELECT';
  end if;
end
$$;

commit;
