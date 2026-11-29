-- Migration: look up an Auth user by email address, for the server only
-- Date: 2026-11-29
--
-- Purpose: the unauthenticated signup and resend-confirmation routes must
-- find out whether an address already belongs to an Auth user, and whether
-- that user has confirmed it, before any public.users row exists for it.
-- service_role holds no SELECT on auth.users, so the read runs as this
-- function's owner.
--
-- What it answers: the user's id and whether the address is confirmed,
-- nothing else about the user. The address is matched exactly after
-- lower-casing both sides; deleted users and SSO users are not matched. At
-- most two rows come back: a second row only says that more than one user
-- matched, and the caller reads that as a failure and sends nothing.
--
-- How it differs from the functions migration 20260923120000_... dropped:
-- this one only reads, is not a trigger, and only service_role may execute it.
--
-- Access: SECURITY DEFINER with an empty search_path, every name qualified.
-- EXECUTE is revoked from PUBLIC, anon and authenticated and granted to
-- service_role only. The DO block checks the end state by property and rolls
-- the file back unless every property holds.
--
-- Interaction with 20260923120000_drop_auth_user_mirror_functions.sql: that
-- file's closing check refuses any SECURITY DEFINER function in public whose
-- body names auth.users. Running it again after this file makes its DO block
-- fail and roll that file back; nothing else changes. That file is left as
-- it is; this file's own DO block holds the narrower rule instead: this
-- function is the only such function.
--
-- Performance: lower(email) may not use an index on auth.users.email. That
-- is accepted for the number of users this project has; revisit it when the
-- table grows.
--
-- The callers treat a failed call as "send nothing", so this file is applied
-- before the code that calls the function is deployed, and removed only after
-- that code is reverted and deployed:
--   drop function if exists public.auth_user_lookup_by_email(text);

begin;

set local lock_timeout = '5s';

create or replace function public.auth_user_lookup_by_email(p_email text)
returns table (user_id uuid, email_confirmed boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select u.id, u.email_confirmed_at is not null
    from auth.users u
   where pg_catalog.lower(u.email) = pg_catalog.lower(p_email)
     and u.deleted_at is null
     and u.is_sso_user = false
   limit 2;
$$;

revoke all on function public.auth_user_lookup_by_email(text)
  from public, anon, authenticated;
grant execute on function public.auth_user_lookup_by_email(text) to service_role;

do $$
declare
  v_fn regprocedure := 'public.auth_user_lookup_by_email(text)'::regprocedure;
  v_owner oid;
  v_prosecdef boolean;
  v_proconfig text[];
  v_proacl aclitem[];
  v_rettype regtype;
  v_retset boolean;
  v_out_columns integer;
  v_others text;
  v_extra_grantees text;
begin
  select p.proowner, p.prosecdef, p.proconfig, p.proacl,
         p.prorettype::regtype, p.proretset,
         (select count(*) from unnest(p.proargmodes) as m(mode) where m.mode = 't')
    into v_owner, v_prosecdef, v_proconfig, v_proacl,
         v_rettype, v_retset, v_out_columns
    from pg_proc p
   where p.oid = v_fn;

  -- 1. This is the only SECURITY DEFINER function in public, outside an
  --    extension, whose body names auth.users.
  select string_agg(p.oid::regprocedure::text, ', ')
    into v_others
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.prosecdef
     and p.prosrc ~* '"?\mauth"?\s*\.\s*"?users\M'
     and p.oid <> v_fn
     and not exists (
           select 1
             from pg_depend d
            where d.classid = 'pg_proc'::regclass
              and d.objid = p.oid
              and d.deptype = 'e'
         );
  if v_others is not null then
    raise exception
      'another security definer function names auth.users in its body: %',
      v_others;
  end if;

  -- 2. It is not a trigger function: it returns a set of rows.
  if v_rettype = 'trigger'::regtype or v_retset is distinct from true then
    raise exception '%: expected a set-returning function, not a trigger', v_fn;
  end if;

  -- 3. EXECUTE is held by the owner and service_role only.
  if v_proacl is null then
    raise exception '%: the default ACL grants EXECUTE to PUBLIC', v_fn;
  end if;
  select string_agg(coalesce(r.rolname, 'PUBLIC'), ', ')
    into v_extra_grantees
    from aclexplode(v_proacl) a
    left join pg_roles r on r.oid = a.grantee
   where a.privilege_type = 'EXECUTE'
     and a.grantee <> v_owner
     and coalesce(r.rolname, '') <> 'service_role';
  if v_extra_grantees is not null then
    raise exception '%: EXECUTE is held beyond its owner and service_role: %',
      v_fn, v_extra_grantees;
  end if;
  if has_function_privilege('anon', v_fn, 'EXECUTE')
     or has_function_privilege('authenticated', v_fn, 'EXECUTE') then
    raise exception '%: anon or authenticated can execute it', v_fn;
  end if;
  if not has_function_privilege('service_role', v_fn, 'EXECUTE') then
    raise exception '%: service_role lacks EXECUTE', v_fn;
  end if;

  -- 4. SECURITY DEFINER, an empty search_path, exactly two output columns.
  if v_prosecdef is distinct from true then
    raise exception '%: expected SECURITY DEFINER', v_fn;
  end if;
  if v_proconfig is null or not ('search_path=""' = any(v_proconfig)) then
    raise exception '%: expected an empty search_path, found %', v_fn, v_proconfig;
  end if;
  if v_out_columns <> 2 then
    raise exception '%: expected two output columns, found %', v_fn, v_out_columns;
  end if;

  -- 5. The owner can read what the function reads, so a call does not fail
  --    with a permission error after the file is applied.
  if not has_schema_privilege(v_owner, 'auth', 'USAGE')
     or not has_table_privilege(v_owner, 'auth.users', 'SELECT') then
    raise exception '%: its owner cannot read auth.users', v_fn;
  end if;
end
$$;

commit;
