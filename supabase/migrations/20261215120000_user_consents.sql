-- Migration: which versions of the Terms of Service and the Privacy Policy a
-- user accepted
-- Date: 2026-12-15
--
-- Purpose: one row per user, item and version: the user accepted that version
-- of that document. The items and their current versions are constants of the
-- application (src/lib/legalVersions.ts), not of this table: a version is
-- named (version_name) and identified by the sha256 of the document's text
-- (content_sha256). The application lets a signed-in user use the protected
-- screens and most of its API only while every item has a row for its current
-- version. A new item is a new value of `item`, with no change to this table.
--
-- accepted_at is set by the database; the application sends no time.
--
-- Writes: only the server writes rows, through the service-role client, and
-- only rows for the verified user and the versions the server knows. No
-- client role can write the table. The application never updates or deletes a
-- row: rows go when the user's public.users row is deleted (on delete
-- cascade), which account deletion does.
--
-- Reads: a signed-in user can read their own rows with the browser key
-- (the policy user_consents_select_own); anon cannot read the table at all.
-- The page middleware reads the rows this way, under the user's own session.
--
-- No row is written for an existing user. A user with no row for the current
-- versions is asked to accept them on their next visit.
--
-- The closing DO block checks the end state by property and rolls the whole
-- file back if it does not hold: then look at what changed the table's
-- access; do not widen this file to make it pass.
--
-- Every object is named with its schema, and search_path is emptied for the
-- transaction, so the policy condition prints with its schema whatever the
-- session's own search_path is.
--
-- Running it again: the table and its rows are kept, the privileges are
-- revoked and granted again, the policy is dropped and created again, and the
-- DO block passes.
--
-- Order: code that reads this table (the page middleware and the API's
-- sign-in check) answers 503 on every protected screen and every API call
-- that checks acceptance when the table is missing. So this file is applied
-- to a database before that code is deployed against it, and removed only
-- after that code is reverted and the reverted code is deployed. Whether it
-- is applied is live state.
--
-- To reverse it (only after the code that reads the table is reverted and
-- deployed everywhere this database is used; this deletes every acceptance
-- record):
--   drop table if exists public.user_consents;

begin;

set local lock_timeout = '5s';
set local search_path = '';

-- The foreign key needs public.users.id to be uuid; stop with a clear message
-- before anything is created if it is not.
do $$
declare
  v_type text;
begin
  select format_type(a.atttypid, a.atttypmod)
    into v_type
    from pg_attribute a
   where a.attrelid = 'public.users'::regclass
     and a.attname = 'id'
     and not a.attisdropped;
  if v_type is distinct from 'uuid' then
    raise exception 'public.users.id is not uuid (found %); this file applies only where it is',
      coalesce(v_type, 'no column');
  end if;
end
$$;

create table if not exists public.user_consents (
  user_id uuid not null references public.users(id) on delete cascade,
  item text not null,
  version_name text not null,
  content_sha256 text not null,
  accepted_at timestamptz not null default now(),
  constraint user_consents_pkey primary key (user_id, item, content_sha256),
  constraint user_consents_item_format
    check (item ~ '^[a-z][a-z0-9_]{0,31}$'),
  constraint user_consents_version_name_length
    check (char_length(version_name) between 1 and 64),
  constraint user_consents_content_sha256_format
    check (content_sha256 ~ '^[0-9a-f]{64}$')
);

alter table public.user_consents enable row level security;

revoke all on table public.user_consents from public, anon, authenticated, service_role;
grant select on table public.user_consents to authenticated;
grant select, insert on table public.user_consents to service_role;

drop policy if exists user_consents_select_own on public.user_consents;
create policy user_consents_select_own
  on public.user_consents
  for select
  to authenticated
  using (auth.uid() = user_id);

do $$
declare
  v_table regclass := 'public.user_consents'::regclass;
  v_expected_qual constant text := '(auth.uid() = user_id)';
  v_denied text[] := array[
    'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'
  ];
  v_role text;
  v_found text;
  v_rls boolean;
  v_policy_count integer;
  v_matching integer;
  v_pk text;
  v_fk text;
begin
  -- MAINTAIN is checked only where the server is PostgreSQL 17 or later.
  if current_setting('server_version_num')::integer >= 170000 then
    v_denied := array_append(v_denied, 'MAINTAIN');
  end if;

  -- 1. The primary key and the cascading foreign key, by definition.
  select pg_get_constraintdef(k.oid) into v_pk
    from pg_constraint k
   where k.conrelid = v_table and k.contype = 'p';
  if v_pk is distinct from 'PRIMARY KEY (user_id, item, content_sha256)' then
    raise exception 'public.user_consents: unexpected primary key: %', coalesce(v_pk, 'none');
  end if;

  select string_agg(pg_get_constraintdef(k.oid), ', ') into v_fk
    from pg_constraint k
   where k.conrelid = v_table and k.contype = 'f';
  if v_fk is distinct from 'FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE' then
    raise exception 'public.user_consents: unexpected foreign keys: %', coalesce(v_fk, 'none');
  end if;

  -- 2. No client role can write the table, at table or column level, and
  --    anon cannot read it.
  foreach v_role in array array['anon', 'authenticated'] loop
    select string_agg(p.privilege, ', ')
      into v_found
      from unnest(v_denied) as p(privilege)
     where has_table_privilege(v_role, v_table, p.privilege);
    if v_found is not null then
      raise exception 'public.user_consents: % holds table privileges: %', v_role, v_found;
    end if;
    if has_any_column_privilege(v_role, v_table, 'INSERT,UPDATE,REFERENCES') then
      raise exception 'public.user_consents: % holds column write privileges', v_role;
    end if;
  end loop;
  if has_table_privilege('anon', v_table, 'SELECT') then
    raise exception 'public.user_consents: anon holds SELECT';
  end if;
  if not has_table_privilege('authenticated', v_table, 'SELECT') then
    raise exception 'public.user_consents: authenticated lacks SELECT';
  end if;

  -- 3. PUBLIC holds no table privilege.
  if exists (
    select 1
      from pg_class c,
           lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
     where c.oid = v_table
       and a.grantee = 0
  ) then
    raise exception 'public.user_consents: PUBLIC holds a table privilege';
  end if;

  -- 4. service_role reads and inserts, and cannot update or delete.
  if not has_table_privilege('service_role', v_table, 'SELECT')
     or not has_table_privilege('service_role', v_table, 'INSERT') then
    raise exception 'public.user_consents: service_role lacks SELECT or INSERT';
  end if;
  if has_table_privilege('service_role', v_table, 'UPDATE')
     or has_table_privilege('service_role', v_table, 'DELETE')
     or has_table_privilege('service_role', v_table, 'TRUNCATE') then
    raise exception 'public.user_consents: service_role holds UPDATE, DELETE or TRUNCATE';
  end if;

  -- 5. RLS on, and exactly one policy: for SELECT, permissive, to
  --    authenticated only, with the condition (auth.uid() = user_id) and no
  --    with check.
  select c.relrowsecurity into v_rls from pg_class c where c.oid = v_table;
  if v_rls is distinct from true then
    raise exception 'public.user_consents: row level security is not enabled';
  end if;
  select count(*),
         count(*) filter (
           where p.polcmd = 'r'
             and p.polpermissive
             and p.polroles = array['authenticated'::regrole::oid]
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
   where p.polrelid = v_table;
  if v_policy_count <> 1 or v_matching <> 1 then
    raise exception
      'public.user_consents: expected exactly one policy, for SELECT, permissive, to authenticated, with the condition % and no with check, found %',
      v_expected_qual, coalesce(v_found, 'no policy');
  end if;
end
$$;

commit;
