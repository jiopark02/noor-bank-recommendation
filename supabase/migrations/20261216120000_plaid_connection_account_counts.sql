-- Migration: record how many bank accounts each Plaid connection shares, and
-- store a new connection under a per-user lock that holds both the connection
-- limit and a limit on the accounts a person links
-- Date: 2026-12-16
--
-- Purpose: plaid_connections.account_count is the number of accounts Plaid
-- reported for the row's Item. NULL means the number is not known; a row
-- stored before this file was applied starts NULL, and no statement here
-- fills it in.
--
-- plaid_connection_store_counted inserts one plaid_connections row for a user,
-- with its account count, under the same transaction-scoped advisory lock
-- plaid_connection_store takes (keyed on the user), so calls of either
-- function for the same user wait for each other. Under the lock it decides,
-- in this order:
--   'limit_reached'          the user already holds p_max_connections rows or
--                            more, whatever their status;
--   'account_count_unknown'  account limit enforced, and a row of the user
--                            has no account count;
--   'account_limit_reached'  account limit enforced, and the user's recorded
--                            accounts plus p_account_count would exceed
--                            p_max_accounts;
--   'stored'                 the row was inserted.
-- Every answer but 'stored' writes nothing.
--
-- p_enforce_account_limit false skips the two account answers, and the row is
-- still inserted with its count; only then may p_account_count be NULL (the
-- count could not be read). The connection limit is decided either way. The
-- limits and the switch are arguments: the application holds their values,
-- and this file holds none.
--
-- plaid_connection_account_count_set writes account_count on one row of one
-- user, under the same lock, and no other column. Answers:
--   'updated'    the row's count was different and is now p_account_count;
--   'unchanged'  the row already held p_account_count;
--   'not_found'  the user has no row for that item_id.
-- It refuses nothing for going over a limit: it records the count as read.
--
-- Errors of both functions: a missing argument, a negative count or a limit
-- below 1 is refused with SQLSTATE 22023; a unique violation from the insert
-- arrives as 23505. Each function sets its own lock_timeout of 2s, so a wait
-- for the user's lock (or for a row lock its write needs) that runs out ends
-- with SQLSTATE 55P03 and writes nothing.
--
-- The access token reaches the store function already encrypted; neither
-- function sees a plaintext token or returns a row.
--
-- Access: EXECUTE on each function is revoked from PUBLIC, anon and
-- authenticated and granted to service_role only. Both are SECURITY INVOKER
-- with an empty search_path, so they run with the caller's privileges:
-- service_role needs SELECT, INSERT and UPDATE of account_count on the table
-- and USAGE on its id sequence, which this file does not grant and the DO
-- block requires. The DO block also checks the column's type and the whole
-- definition of its constraint, the types of the columns the store function
-- writes (user_id must be uuid), each function's arguments, return type,
-- language, volatility, security, settings, strictness, parameter defaults,
-- owner (the role running this file) and body, that no other function of
-- either name exists, and each function's expanded ACL: EXECUTE held by its
-- owner and service_role and by no one else, without grant option for
-- service_role. It rolls the file back unless every property holds.
--
-- A body is compared by the md5 of its text with carriage returns dropped, so
-- a file run with CRLF line endings passes. A change to a body, a comment
-- inside it included, changes the md5 the DO block expects.
--
-- plaid_connection_store is left as it is, so code that still calls it keeps
-- working; such code writes rows with no account count.
--
-- Order: the application reads a missing store function as a store that may
-- have committed, reads the row again, finds none and revokes the new Item,
-- so this file is applied before the code that calls either function is
-- deployed, and removed only after that code is reverted.
--
-- To reverse it (after the application code that calls these functions is
-- reverted and deployed):
--   drop function if exists public.plaid_connection_store_counted(uuid, text, text, text, text, integer, integer, integer, boolean);
--   drop function if exists public.plaid_connection_account_count_set(uuid, text, integer);
--   alter table public.plaid_connections drop constraint if exists plaid_connections_account_count_nonnegative;
--   alter table public.plaid_connections drop column if exists account_count;

begin;

set local lock_timeout = '5s';

alter table public.plaid_connections
  add column if not exists account_count integer;

alter table public.plaid_connections
  drop constraint if exists plaid_connections_account_count_nonnegative;
alter table public.plaid_connections
  add constraint plaid_connections_account_count_nonnegative
  check (account_count is null or account_count >= 0);

create or replace function public.plaid_connection_store_counted(
  p_user_id uuid,
  p_access_token text,
  p_item_id text,
  p_institution_name text,
  p_institution_id text,
  p_max_connections integer,
  p_account_count integer,
  p_max_accounts integer,
  p_enforce_account_limit boolean
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  v_count bigint;
  v_unknown bigint;
  v_accounts bigint;
begin
  if p_user_id is null
     or p_access_token is null
     or p_item_id is null
     or p_institution_name is null
     or p_institution_id is null
     or p_max_connections is null or p_max_connections < 1
     or p_max_accounts is null or p_max_accounts < 1
     or p_enforce_account_limit is null
     or p_account_count < 0
     or (p_account_count is null and p_enforce_account_limit) then
    raise exception 'plaid_connection_store_counted: invalid arguments'
      using errcode = '22023';
  end if;

  -- The same key plaid_connection_store takes, so calls of both functions
  -- for one user serialize here. Every read below runs after the lock is
  -- held, so it sees every row a call that held the lock before this one
  -- committed.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('plaid_connections:' || p_user_id::text, 0));

  select pg_catalog.count(*),
         pg_catalog.count(*) filter (where c.account_count is null),
         coalesce(pg_catalog.sum(c.account_count), 0)
    into v_count, v_unknown, v_accounts
    from public.plaid_connections c
   where c.user_id = p_user_id;

  if v_count >= p_max_connections then
    return 'limit_reached';
  end if;

  if p_enforce_account_limit then
    if v_unknown > 0 then
      return 'account_count_unknown';
    end if;
    if v_accounts + p_account_count > p_max_accounts then
      return 'account_limit_reached';
    end if;
  end if;

  insert into public.plaid_connections
    (user_id, access_token, item_id, institution_name, institution_id, status, account_count)
  values
    (p_user_id, p_access_token, p_item_id, p_institution_name, p_institution_id, 'active', p_account_count);

  return 'stored';
end
$$;

revoke all on function public.plaid_connection_store_counted(uuid, text, text, text, text, integer, integer, integer, boolean)
  from public, anon, authenticated;
grant execute on function public.plaid_connection_store_counted(uuid, text, text, text, text, integer, integer, integer, boolean)
  to service_role;

create or replace function public.plaid_connection_account_count_set(
  p_user_id uuid,
  p_item_id text,
  p_account_count integer
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  v_updated integer;
begin
  if p_user_id is null
     or p_item_id is null
     or p_account_count is null or p_account_count < 0 then
    raise exception 'plaid_connection_account_count_set: invalid arguments'
      using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('plaid_connections:' || p_user_id::text, 0));

  update public.plaid_connections c
     set account_count = p_account_count
   where c.user_id = p_user_id
     and c.item_id = p_item_id
     and c.account_count is distinct from p_account_count;
  get diagnostics v_updated = row_count;

  if v_updated > 0 then
    return 'updated';
  end if;

  if exists (
    select 1
      from public.plaid_connections c
     where c.user_id = p_user_id
       and c.item_id = p_item_id
  ) then
    return 'unchanged';
  end if;

  return 'not_found';
end
$$;

revoke all on function public.plaid_connection_account_count_set(uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.plaid_connection_account_count_set(uuid, text, integer)
  to service_role;

do $$
declare
  v_table regclass := 'public.plaid_connections'::regclass;
  v_sequence regclass := 'public.plaid_connections_id_seq'::regclass;
  v_store regprocedure :=
    'public.plaid_connection_store_counted(uuid, text, text, text, text, integer, integer, integer, boolean)'::regprocedure;
  v_set regprocedure :=
    'public.plaid_connection_account_count_set(uuid, text, integer)'::regprocedure;
  v_fn regprocedure;
  v_expected_args text;
  v_columns text[];
  v_missing text;
  v_constraint text;
  v_overloads integer;
  v_args text;
  v_result text;
  v_lang text;
  v_volatile "char";
  v_prosecdef boolean;
  v_proconfig text[];
  v_proacl aclitem[];
  v_owner oid;
  v_acl text[];
  v_strict boolean;
  v_defaults smallint;
  v_retset boolean;
  v_body_md5 text;
  v_expected_body_md5 text;
begin
  -- 1. The columns the functions write, with the types they write them as.
  --    user_id must be uuid: the argument is uuid, and the comparisons have
  --    no operator between uuid and text.
  select array_agg(
           format('%s %s', a.attname, format_type(a.atttypid, a.atttypmod))
           order by a.attname collate "C"
         )
    into v_columns
    from pg_attribute a
   where a.attrelid = v_table
     and a.attnum > 0
     and not a.attisdropped
     and a.attname in (
       'user_id', 'access_token', 'item_id', 'institution_name',
       'institution_id', 'status', 'account_count'
     );
  if v_columns is null
     or array_length(v_columns, 1) <> 7
     or v_columns[1] <> 'access_token text'
     or v_columns[2] <> 'account_count integer'
     or v_columns[3] <> 'institution_id text'
     or v_columns[4] <> 'institution_name text'
     or v_columns[5] <> 'item_id text'
     or v_columns[6] !~ '^status (text|character varying(\(\d+\))?)$'
     or v_columns[7] <> 'user_id uuid' then
    raise exception
      'public.plaid_connections: unexpected columns for the account count functions: %', v_columns;
  end if;

  --    account_count is nullable: NULL is how a row says its count is not
  --    known, and rows stored before this file have no count.
  if exists (
    select 1
      from pg_attribute a
     where a.attrelid = v_table
       and a.attname = 'account_count'
       and a.attnotnull
  ) then
    raise exception 'public.plaid_connections.account_count: expected nullable';
  end if;

  --    The whole definition, as the server writes it back.
  select pg_get_constraintdef(k.oid)
    into v_constraint
    from pg_constraint k
   where k.conrelid = v_table
     and k.conname = 'plaid_connections_account_count_nonnegative'
     and k.contype = 'c'
     and k.convalidated;
  if v_constraint is distinct from
     'CHECK (((account_count IS NULL) OR (account_count >= 0)))' then
    raise exception
      'public.plaid_connections: unexpected account_count constraint: %', v_constraint;
  end if;

  --    Every other column the insert leaves out can be left out: it is
  --    nullable, or it has a default, an identity or a generated value.
  select string_agg(a.attname, ', ' order by a.attname collate "C")
    into v_missing
    from pg_attribute a
   where a.attrelid = v_table
     and a.attnum > 0
     and not a.attisdropped
     and a.attname not in (
       'user_id', 'access_token', 'item_id', 'institution_name',
       'institution_id', 'status', 'account_count'
     )
     and a.attnotnull
     and not a.atthasdef
     and a.attidentity = ''
     and a.attgenerated = '';
  if v_missing is not null then
    raise exception
      'public.plaid_connections: NOT NULL columns without a default that the store function does not write: %',
      v_missing;
  end if;

  -- 2. service_role can do what the functions do as SECURITY INVOKER.
  if not has_table_privilege('service_role', v_table, 'SELECT')
     or not has_table_privilege('service_role', v_table, 'INSERT') then
    raise exception
      'public.plaid_connections: service_role lacks SELECT or INSERT; this file grants no table privilege';
  end if;
  if not has_column_privilege('service_role', v_table, 'account_count', 'UPDATE') then
    raise exception
      'public.plaid_connections.account_count: service_role lacks UPDATE; this file grants no table privilege';
  end if;
  if not has_sequence_privilege('service_role', v_sequence, 'USAGE') then
    raise exception
      'public.plaid_connections_id_seq: service_role lacks USAGE; inserts would fail on nextval()';
  end if;

  -- 3. One function of each name, with its definition, and 4. its expanded
  --    ACL: EXECUTE held by the owner and service_role, by no one else, and
  --    no other privilege. A null ACL is the default, which grants EXECUTE to
  --    PUBLIC.
  foreach v_fn in array array[v_store, v_set] loop
    select count(*)
      into v_overloads
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname = (select q.proname from pg_proc q where q.oid = v_fn);
    if v_overloads <> 1 then
      raise exception '%: expected exactly one function of this name, found %',
        v_fn, v_overloads;
    end if;

    select pg_get_function_identity_arguments(p.oid),
           format_type(p.prorettype, null),
           l.lanname,
           p.provolatile,
           p.prosecdef,
           p.proconfig,
           p.proacl,
           p.proowner,
           p.proisstrict,
           p.pronargdefaults,
           p.proretset,
           md5(replace(p.prosrc, chr(13), ''))
      into v_args, v_result, v_lang, v_volatile, v_prosecdef, v_proconfig,
           v_proacl, v_owner, v_strict, v_defaults, v_retset, v_body_md5
      from pg_proc p
      join pg_language l on l.oid = p.prolang
     where p.oid = v_fn;

    v_expected_args := case
      when v_fn = v_store then
        'p_user_id uuid, p_access_token text, p_item_id text, p_institution_name text, p_institution_id text, p_max_connections integer, p_account_count integer, p_max_accounts integer, p_enforce_account_limit boolean'
      else
        'p_user_id uuid, p_item_id text, p_account_count integer'
    end;
    if v_args is distinct from v_expected_args then
      raise exception '%: unexpected arguments: %', v_fn, v_args;
    end if;
    if v_result is distinct from 'text' then
      raise exception '%: expected to return text, returns %', v_fn, v_result;
    end if;
    if v_lang is distinct from 'plpgsql' then
      raise exception '%: expected plpgsql, found %', v_fn, v_lang;
    end if;
    if v_volatile is distinct from 'v' then
      raise exception '%: expected VOLATILE, found %', v_fn, v_volatile;
    end if;
    if v_prosecdef then
      raise exception '%: expected SECURITY INVOKER', v_fn;
    end if;
    if v_proconfig is null
       or array_length(v_proconfig, 1) <> 2
       or not ('search_path=""' = any(v_proconfig))
       or not ('lock_timeout=2s' = any(v_proconfig)) then
      raise exception
        '%: expected exactly an empty search_path and lock_timeout=2s, found %',
        v_fn, v_proconfig;
    end if;
    if v_strict then
      raise exception '%: expected not STRICT', v_fn;
    end if;
    if v_defaults <> 0 then
      raise exception '%: expected no parameter defaults, found %', v_fn, v_defaults;
    end if;
    if v_retset then
      raise exception '%: expected one value, returns a set', v_fn;
    end if;
    if v_owner is distinct from
       (select r.oid from pg_roles r where r.rolname = current_user) then
      raise exception '%: expected to be owned by %, owned by %',
        v_fn, current_user, pg_get_userbyid(v_owner);
    end if;
    v_expected_body_md5 := case
      when v_fn = v_store then '943813495bc668dab8adc526a275b489'
      else '526b8e9342a9b32a58cba28fa7ac7875'
    end;
    if v_body_md5 is distinct from v_expected_body_md5 then
      raise exception '%: unexpected body, md5 %', v_fn, v_body_md5;
    end if;

    if v_proacl is null then
      raise exception '%: the ACL is the default, which grants EXECUTE to PUBLIC', v_fn;
    end if;
    select array_agg(e.entry order by e.entry collate "C")
      into v_acl
      from (
        select format(
                 '%s %s%s',
                 case
                   when a.grantee = 0 then 'PUBLIC'
                   when a.grantee = v_owner then 'OWNER'
                   else pg_get_userbyid(a.grantee)::text
                 end,
                 a.privilege_type,
                 case when a.is_grantable then ' WITH GRANT OPTION' else '' end
               ) as entry
          from aclexplode(v_proacl) a
      ) e;
    if v_acl is distinct from array['OWNER EXECUTE', 'service_role EXECUTE'] then
      raise exception '%: unexpected ACL: %', v_fn, v_acl;
    end if;

    -- 5. Through the privilege functions too, which also see role membership.
    if has_function_privilege('anon', v_fn, 'EXECUTE')
       or has_function_privilege('authenticated', v_fn, 'EXECUTE') then
      raise exception '%: anon or authenticated holds EXECUTE', v_fn;
    end if;
    if not has_function_privilege('service_role', v_fn, 'EXECUTE') then
      raise exception '%: service_role lacks EXECUTE', v_fn;
    end if;
  end loop;
end
$$;

commit;
