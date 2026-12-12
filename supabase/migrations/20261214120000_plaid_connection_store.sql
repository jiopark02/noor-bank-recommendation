-- Migration: store a Plaid connection under a per-user lock that holds the
-- connection limit
-- Date: 2026-12-14
--
-- Purpose: plaid_connection_store inserts one plaid_connections row for a
-- user only while that user holds fewer rows than p_max_connections, and
-- decides that under a transaction-scoped advisory lock keyed on the user.
-- Without the lock, two exchanges of the same user that each counted below
-- the limit could both insert and leave the user above it. With it, the
-- second call waits for the first to commit, then counts again and sees the
-- first call's row.
--
-- Every row of the user is counted, whatever its status. The limit is an
-- argument: the application holds its value, and this file holds none.
--
-- Answers:
--   'stored'        the row was inserted;
--   'limit_reached' the user already holds p_max_connections rows or more,
--                   and nothing was written.
-- Every other outcome is an error: an argument that is null, or a limit below
-- 1, is refused with SQLSTATE 22023; a unique violation from the insert
-- arrives as 23505, as it did from the direct insert this function replaces.
--
-- The function sets its own lock_timeout of 2s, so a wait for the user's lock
-- (or for a row lock the insert needs) that runs out ends with SQLSTATE 55P03
-- and writes nothing. That wait happens only between calls for the same user.
--
-- The access token reaches this function already encrypted; the function
-- never sees a plaintext token and never returns the row.
--
-- Access: EXECUTE is revoked from PUBLIC, anon and authenticated and granted
-- to service_role only. The function is SECURITY INVOKER with an empty
-- search_path, so it runs with the caller's privileges: service_role needs
-- SELECT and INSERT on the table and USAGE on its id sequence, which this
-- file does not grant and the DO block requires. The DO block also checks the
-- types of the columns the function writes (user_id must be uuid), the
-- function's arguments, return type, language, volatility, security and
-- settings, that no other function of this name exists, and the function's
-- expanded ACL: EXECUTE held by its owner and service_role and by no one
-- else. It rolls the file back unless every property holds.
--
-- Order: the application reads a missing function as a store that may have
-- committed, reads the row again, finds none and revokes the new Item, so
-- this file is applied before the code that calls the function is deployed,
-- and removed only after that code is reverted.
--
-- To reverse it (after the application code that calls the function is
-- reverted and deployed):
--   drop function if exists public.plaid_connection_store(uuid, text, text, text, text, integer);

begin;

set local lock_timeout = '5s';

create or replace function public.plaid_connection_store(
  p_user_id uuid,
  p_access_token text,
  p_item_id text,
  p_institution_name text,
  p_institution_id text,
  p_max_connections integer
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
begin
  if p_user_id is null
     or p_access_token is null
     or p_item_id is null
     or p_institution_name is null
     or p_institution_id is null
     or p_max_connections is null or p_max_connections < 1 then
    raise exception 'plaid_connection_store: invalid arguments'
      using errcode = '22023';
  end if;

  -- Concurrent calls for the same user serialize here. The count below runs
  -- after the lock is held, so it sees every row a call that held the lock
  -- before this one committed.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('plaid_connections:' || p_user_id::text, 0));

  select pg_catalog.count(*)
    into v_count
    from public.plaid_connections c
   where c.user_id = p_user_id;

  if v_count >= p_max_connections then
    return 'limit_reached';
  end if;

  insert into public.plaid_connections
    (user_id, access_token, item_id, institution_name, institution_id, status)
  values
    (p_user_id, p_access_token, p_item_id, p_institution_name, p_institution_id, 'active');

  return 'stored';
end
$$;

revoke all on function public.plaid_connection_store(uuid, text, text, text, text, integer)
  from public, anon, authenticated;
grant execute on function public.plaid_connection_store(uuid, text, text, text, text, integer)
  to service_role;

do $$
declare
  v_table regclass := 'public.plaid_connections'::regclass;
  v_sequence regclass := 'public.plaid_connections_id_seq'::regclass;
  v_fn regprocedure :=
    'public.plaid_connection_store(uuid, text, text, text, text, integer)'::regprocedure;
  v_columns text[];
  v_missing text;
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
begin
  -- 1. The columns the function writes, with the types it writes them as.
  --    user_id must be uuid: the argument is uuid, and the comparison in the
  --    count has no operator between uuid and text.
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
       'institution_id', 'status'
     );
  if v_columns is null
     or array_length(v_columns, 1) <> 6
     or v_columns[1] <> 'access_token text'
     or v_columns[2] <> 'institution_id text'
     or v_columns[3] <> 'institution_name text'
     or v_columns[4] <> 'item_id text'
     or v_columns[5] !~ '^status (text|character varying(\(\d+\))?)$'
     or v_columns[6] <> 'user_id uuid' then
    raise exception
      'public.plaid_connections: unexpected columns for the store function: %', v_columns;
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
       'institution_id', 'status'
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

  -- 2. service_role can do what the function does as SECURITY INVOKER.
  if not has_table_privilege('service_role', v_table, 'SELECT')
     or not has_table_privilege('service_role', v_table, 'INSERT') then
    raise exception
      'public.plaid_connections: service_role lacks SELECT or INSERT; this file grants no table privilege';
  end if;
  if not has_sequence_privilege('service_role', v_sequence, 'USAGE') then
    raise exception
      'public.plaid_connections_id_seq: service_role lacks USAGE; inserts would fail on nextval()';
  end if;

  -- 3. One function of this name, with this definition.
  select count(*)
    into v_overloads
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname = 'plaid_connection_store';
  if v_overloads <> 1 then
    raise exception
      'public.plaid_connection_store: expected exactly one function of this name, found %',
      v_overloads;
  end if;

  select pg_get_function_identity_arguments(p.oid),
         format_type(p.prorettype, null),
         l.lanname,
         p.provolatile,
         p.prosecdef,
         p.proconfig,
         p.proacl,
         p.proowner
    into v_args, v_result, v_lang, v_volatile, v_prosecdef, v_proconfig,
         v_proacl, v_owner
    from pg_proc p
    join pg_language l on l.oid = p.prolang
   where p.oid = v_fn;

  if v_args is distinct from
     'p_user_id uuid, p_access_token text, p_item_id text, p_institution_name text, p_institution_id text, p_max_connections integer' then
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

  -- 4. The expanded ACL: EXECUTE held by the owner and service_role, by no
  --    one else, and no other privilege. A null ACL is the default, which
  --    grants EXECUTE to PUBLIC.
  if v_proacl is null then
    raise exception '%: the ACL is the default, which grants EXECUTE to PUBLIC', v_fn;
  end if;
  select array_agg(e.entry order by e.entry collate "C")
    into v_acl
    from (
      select format(
               '%s %s',
               case
                 when a.grantee = 0 then 'PUBLIC'
                 when a.grantee = v_owner then 'OWNER'
                 else pg_get_userbyid(a.grantee)::text
               end,
               a.privilege_type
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
end
$$;

commit;
