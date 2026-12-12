-- Migration: request limits for routes called before sign-in
-- Date: 2026-12-13
--
-- Purpose: one row per (bucket, key) for the routes that answer callers who
-- are not signed in. A bucket names one route's limit; the key is a keyed
-- hash the application computes from the caller's network address.
-- prelogin_request_claim decides, in one statement, whether another request
-- may pass now: at most p_max_count inside a window of p_window_seconds that
-- starts at the first request of the window. A claim that passes records
-- itself; one that does not changes nothing. Concurrent claims for the same
-- row serialize on the row lock of the upsert, so two of them cannot both
-- pass the last place of a window.
--
-- The count, the window length and the retention are arguments: the
-- application holds their values, and this file holds none. Both functions
-- refuse an argument that is null or out of shape with SQLSTATE 22023 rather
-- than deciding on it.
--
-- What a row holds: the bucket name, a 64-character lower-case hex hash, one
-- timestamp and a count. No network address, no email address, no user id.
-- The table's check constraints and the claim's argument check both refuse a
-- key that is not in the hash's shape, so an address in clear text cannot be
-- stored through this file's objects.
--
-- Retention: prelogin_request_prune deletes every row whose window started at
-- least p_retention_seconds ago and answers how many it deleted. The claim
-- compares the window itself, so a prune that fails or does not run keeps
-- rows longer and changes no answer.
--
-- Access: service role only. RLS is on with no policies; every privilege on
-- the table and EXECUTE on both functions is revoked from PUBLIC, anon and
-- authenticated. service_role is granted exactly what the two functions use
-- on the table (SELECT, INSERT, UPDATE, DELETE), and EXECUTE on both. The
-- functions are SECURITY INVOKER with an empty search_path, so they run with
-- the caller's privileges. The table is not part of the account export: a
-- row carries no user id and belongs to no account. The DO block checks the
-- end state by property and rolls the file back unless every property holds.
-- The table's kind, columns, constraints and indexes are compared with their
-- definitions, not their names, and it must have no trigger and no
-- inheritance or partition link, so a table of this name already present in
-- another shape (which create table if not exists would keep) fails the file.
-- Running the file again over its own table passes.
--
-- Order: the application treats a failed claim as "do not serve", so this
-- file is applied before the code that calls either function is deployed,
-- and removed only after that code is reverted.
--
-- To reverse it (after the application code that calls the functions is
-- reverted and deployed):
--   drop function if exists public.prelogin_request_prune(integer);
--   drop function if exists public.prelogin_request_claim(text, text, integer, integer);
--   drop table if exists public.prelogin_request_counts;

begin;

set local lock_timeout = '5s';

create table if not exists public.prelogin_request_counts (
  bucket        text not null,
  key_hash      text not null,
  window_start  timestamptz not null,
  window_count  int not null,
  constraint prelogin_request_counts_pkey primary key (bucket, key_hash),
  constraint prelogin_request_counts_bucket_shape check (bucket ~ '^[a-z_]{1,32}$'),
  constraint prelogin_request_counts_key_hash_shape check (key_hash ~ '^[0-9a-f]{64}$')
);

revoke all on table public.prelogin_request_counts from public, anon, authenticated;
-- A default ACL can hand service_role every table privilege at creation; take
-- them back so it holds only the four the functions use.
revoke all on table public.prelogin_request_counts from service_role;
grant select, insert, update, delete on table public.prelogin_request_counts to service_role;
alter table public.prelogin_request_counts enable row level security;

create or replace function public.prelogin_request_claim(
  p_bucket text,
  p_key_hash text,
  p_max_count integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_window interval;
  v_claimed boolean;
begin
  if p_bucket is null or p_bucket !~ '^[a-z_]{1,32}$'
     or p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$'
     or p_max_count is null or p_max_count < 1
     or p_window_seconds is null or p_window_seconds < 1 then
    raise exception 'prelogin_request_claim: invalid arguments'
      using errcode = '22023';
  end if;

  v_window := pg_catalog.make_interval(secs => p_window_seconds);

  with claimed as (
    insert into public.prelogin_request_counts as s
      (bucket, key_hash, window_start, window_count)
    values (p_bucket, p_key_hash, pg_catalog.now(), 1)
    on conflict (bucket, key_hash) do update
       set window_start = case
             when s.window_start <= pg_catalog.now() - v_window
               then pg_catalog.now()
             else s.window_start
           end,
           window_count = case
             when s.window_start <= pg_catalog.now() - v_window
               then 1
             else s.window_count + 1
           end
     where s.window_start <= pg_catalog.now() - v_window
        or s.window_count < p_max_count
    returning true
  )
  select exists (select 1 from claimed) into v_claimed;

  return v_claimed;
end
$$;

create or replace function public.prelogin_request_prune(
  p_retention_seconds integer
)
returns integer
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  if p_retention_seconds is null or p_retention_seconds < 1 then
    raise exception 'prelogin_request_prune: invalid arguments'
      using errcode = '22023';
  end if;

  delete from public.prelogin_request_counts
   where window_start <= pg_catalog.now()
         - pg_catalog.make_interval(secs => p_retention_seconds);

  get diagnostics v_deleted = row_count;
  return v_deleted;
end
$$;

revoke all on function public.prelogin_request_claim(text, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.prelogin_request_claim(text, text, integer, integer) to service_role;

revoke all on function public.prelogin_request_prune(integer)
  from public, anon, authenticated;
grant execute on function public.prelogin_request_prune(integer) to service_role;

do $$
declare
  v_table regclass := 'public.prelogin_request_counts'::regclass;
  v_fns regprocedure[] := array[
    'public.prelogin_request_claim(text, text, integer, integer)'::regprocedure,
    'public.prelogin_request_prune(integer)'::regprocedure
  ];
  v_fn regprocedure;
  v_privileges text[] := array[
    'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'
  ];
  v_remaining text;
  v_rls boolean;
  v_policies integer;
  v_proacl aclitem[];
  v_prosecdef boolean;
  v_proconfig text[];
  v_columns text[];
  v_constraints text[];
  v_relkind "char";
  v_indexes text[];
begin
  -- MAINTAIN exists from PostgreSQL 17; has_table_privilege rejects it before.
  if current_setting('server_version_num')::integer >= 170000 then
    v_privileges := v_privileges || 'MAINTAIN'::text;
  end if;

  -- 1. No table privilege for anon or authenticated, at table or column level.
  select string_agg(format('%s %s', r.role_name, p.privilege), ', ')
    into v_remaining
    from unnest(array['anon', 'authenticated']) as r(role_name)
   cross join unnest(v_privileges) as p(privilege)
   where has_table_privilege(r.role_name, v_table, p.privilege)
      or has_any_column_privilege(r.role_name, v_table, 'SELECT,INSERT,UPDATE,REFERENCES');
  if v_remaining is not null then
    raise exception
      'public.prelogin_request_counts: client roles still hold privileges after revoke: %',
      v_remaining;
  end if;

  -- 2. No table privilege for PUBLIC (grantee 0).
  if exists (
    select 1
      from pg_class c,
           lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
     where c.oid = v_table
       and a.grantee = 0
  ) then
    raise exception 'public.prelogin_request_counts: PUBLIC still holds a table privilege';
  end if;

  -- 3. RLS on, no policies.
  select c.relrowsecurity into v_rls from pg_class c where c.oid = v_table;
  if v_rls is distinct from true then
    raise exception 'public.prelogin_request_counts: row level security is not enabled';
  end if;
  select count(*) into v_policies from pg_policy where polrelid = v_table;
  if v_policies <> 0 then
    raise exception 'public.prelogin_request_counts: expected no policies, found %', v_policies;
  end if;

  -- 4. service_role reads, inserts, updates and deletes, and holds nothing else.
  if not has_table_privilege('service_role', v_table, 'SELECT')
     or not has_table_privilege('service_role', v_table, 'INSERT')
     or not has_table_privilege('service_role', v_table, 'UPDATE')
     or not has_table_privilege('service_role', v_table, 'DELETE') then
    raise exception
      'public.prelogin_request_counts: service_role lacks SELECT, INSERT, UPDATE or DELETE';
  end if;
  select string_agg(p.privilege, ', ')
    into v_remaining
    from unnest(v_privileges) as p(privilege)
   where p.privilege not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
     and has_table_privilege('service_role', v_table, p.privilege);
  if v_remaining is not null then
    raise exception
      'public.prelogin_request_counts: service_role holds privileges beyond SELECT, INSERT, UPDATE, DELETE: %',
      v_remaining;
  end if;

  -- 5. The table is the one this file describes, compared by definition and
  --    not by name or count: create table if not exists keeps a table that
  --    is already there, whatever its shape. A table created before this
  --    file in any other shape fails here.
  --
  --    5a. Exactly these columns, in this order, each with this type and NOT
  --        NULL, and none with a default, an identity or a generated value.
  select array_agg(
           format(
             '%s %s %s',
             a.attname,
             format_type(a.atttypid, a.atttypmod),
             case when a.attnotnull then 'not null' else 'null' end
           )
           order by a.attnum
         )
    into v_columns
    from pg_attribute a
   where a.attrelid = v_table
     and a.attnum > 0
     and not a.attisdropped;
  if v_columns is distinct from array[
    'bucket text not null',
    'key_hash text not null',
    'window_start timestamp with time zone not null',
    'window_count integer not null'
  ] then
    raise exception
      'public.prelogin_request_counts: unexpected columns: %', v_columns;
  end if;
  if exists (
    select 1
      from pg_attribute a
     where a.attrelid = v_table
       and a.attnum > 0
       and not a.attisdropped
       and (a.atthasdef or a.attidentity <> '' or a.attgenerated <> '')
  ) then
    raise exception
      'public.prelogin_request_counts: a column has a default, an identity or a generated value';
  end if;

  --    5b. Exactly these constraints, by their definitions: the primary key
  --        the claim's on conflict names, and the two shape checks. Every
  --        constraint is counted whatever its name; NOT NULL constraints
  --        (catalogued from PostgreSQL 18) are left to 5a. The order is
  --        fixed with the C collation so it does not depend on the server.
  select array_agg(
           format('%s %s', c.contype, pg_get_constraintdef(c.oid))
           order by c.contype, pg_get_constraintdef(c.oid) collate "C"
         )
    into v_constraints
    from pg_constraint c
   where c.conrelid = v_table
     and c.contype <> 'n';
  if v_constraints is distinct from array[
    'c CHECK ((bucket ~ ''^[a-z_]{1,32}$''::text))',
    'c CHECK ((key_hash ~ ''^[0-9a-f]{64}$''::text))',
    'p PRIMARY KEY (bucket, key_hash)'
  ] then
    raise exception
      'public.prelogin_request_counts: unexpected constraints: %', v_constraints;
  end if;

  --    5c. Every one of them is validated, so rows stored before a check was
  --        added are held to it too.
  if exists (
    select 1
      from pg_constraint c
     where c.conrelid = v_table
       and c.contype <> 'n'
       and not c.convalidated
  ) then
    raise exception
      'public.prelogin_request_counts: a constraint is not validated';
  end if;

  --    5d. An ordinary table, with no parent and no child: neither an
  --        inheritance link nor a partition in either direction.
  select c.relkind into v_relkind from pg_class c where c.oid = v_table;
  if v_relkind is distinct from 'r' then
    raise exception
      'public.prelogin_request_counts: expected an ordinary table, found relkind %', v_relkind;
  end if;
  if exists (
    select 1
      from pg_inherits h
     where h.inhrelid = v_table
        or h.inhparent = v_table
  ) then
    raise exception
      'public.prelogin_request_counts: the table has an inheritance or partition link';
  end if;

  --    5e. Exactly one index, the primary key's, by its definition, and it is
  --        valid and ready. The search_path is emptied for the rest of this
  --        transaction first, so pg_get_indexdef always qualifies the table
  --        name and its text does not depend on the caller's search_path.
  perform pg_catalog.set_config('search_path', '', true);
  select array_agg(
           pg_catalog.pg_get_indexdef(i.indexrelid)
           order by pg_catalog.pg_get_indexdef(i.indexrelid) collate "C"
         )
    into v_indexes
    from pg_catalog.pg_index i
   where i.indrelid = v_table;
  if v_indexes is distinct from array[
    'CREATE UNIQUE INDEX prelogin_request_counts_pkey ON public.prelogin_request_counts USING btree (bucket, key_hash)'
  ] then
    raise exception
      'public.prelogin_request_counts: unexpected indexes: %', v_indexes;
  end if;
  if exists (
    select 1
      from pg_catalog.pg_index i
     where i.indrelid = v_table
       and not (i.indisvalid and i.indisready)
  ) then
    raise exception
      'public.prelogin_request_counts: an index is not valid or not ready';
  end if;

  --    5f. No trigger other than the ones PostgreSQL makes for itself.
  if exists (
    select 1
      from pg_catalog.pg_trigger t
     where t.tgrelid = v_table
       and not t.tgisinternal
  ) then
    raise exception
      'public.prelogin_request_counts: the table has a trigger';
  end if;

  -- 6. Each function: no EXECUTE for anon, authenticated or PUBLIC, EXECUTE
  --    for service_role, SECURITY INVOKER, empty search_path.
  foreach v_fn in array v_fns loop
    if has_function_privilege('anon', v_fn, 'EXECUTE')
       or has_function_privilege('authenticated', v_fn, 'EXECUTE') then
      raise exception '%: anon or authenticated still holds EXECUTE', v_fn;
    end if;
    select p.proacl, p.prosecdef, p.proconfig
      into v_proacl, v_prosecdef, v_proconfig
      from pg_proc p
     where p.oid = v_fn;
    -- A null ACL is the default, which grants EXECUTE to PUBLIC.
    if v_proacl is null
       or exists (select 1 from aclexplode(v_proacl) a where a.grantee = 0) then
      raise exception '%: PUBLIC still holds EXECUTE', v_fn;
    end if;
    if not has_function_privilege('service_role', v_fn, 'EXECUTE') then
      raise exception '%: service_role lacks EXECUTE', v_fn;
    end if;
    if v_prosecdef then
      raise exception '%: expected SECURITY INVOKER', v_fn;
    end if;
    if v_proconfig is null or not ('search_path=""' = any(v_proconfig)) then
      raise exception '%: expected an empty search_path, found %', v_fn, v_proconfig;
    end if;
  end loop;
end
$$;

commit;
