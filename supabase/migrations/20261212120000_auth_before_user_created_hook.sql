-- Migration: a Before User Created hook that lets only the signup route and
-- Google create Auth users
-- Date: 2026-12-12
--
-- Purpose: once the project allows new users, anyone holding the public
-- browser key can ask the Auth API to create a user directly: an email and
-- password signup, a one-time code or magic link to a new address, an
-- anonymous sign-in, or a sign-in with a provider other than Google. None of
-- those passes through the signup route, its send limit or its
-- first-password mark. Supabase Auth calls this function with the user it is
-- about to create, before creating it, and creates the user only when the
-- answer is an empty object.
--
-- What it allows, and nothing else:
--   - app_metadata.provider is exactly "google": a first Google sign-in.
--   - app_metadata.password_unset is the JSON value true: the mark the
--     signup route's admin creation call writes. A user cannot write
--     app_metadata, so a request made with the browser key cannot carry it.
-- A user whose is_anonymous is true is refused whatever else it carries.
-- Every other event, one of an unexpected shape included, gets an error
-- object with http_code 403, which the Auth server returns to the caller,
-- and no user is created. The function reads no table and never raises: an
-- exception in a hook also blocks the creation, but the refusal is meant to
-- be an answer the function chooses.
--
-- Adding a provider is a new migration that replaces this function.
--
-- Registration: the function changes nothing until it is registered as the
-- project's Before User Created hook (Authentication -> Hooks in the
-- dashboard). While it is registered, a missing or failing function refuses
-- every new user, Google included. So this file is applied before the hook
-- is registered, and the hook is unregistered before the function is
-- dropped. To reverse it, unregister the hook, then:
--   drop function if exists public.auth_before_user_created(jsonb);
-- The USAGE grant on schema public below is left in place by that drop.
--
-- Access: SECURITY INVOKER with an empty search_path, as Supabase advises
-- for hook functions; it runs as supabase_auth_admin, the role the Auth
-- server uses. Supabase documents that role as holding no USAGE on schema
-- public, so this file grants it. EXECUTE is revoked from PUBLIC, anon,
-- authenticated and service_role and granted to supabase_auth_admin only.
--
-- The function is not SECURITY DEFINER and names no table of the auth
-- schema, so the closing check of
-- 20261129120000_auth_user_lookup_by_email.sql keeps holding.
--
-- The DO block checks the end state by property, calls the function with
-- sample events, and rolls the file back unless every property holds and
-- every answer is the expected one.

begin;

set local lock_timeout = '5s';

create or replace function public.auth_before_user_created(event jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select case
    when event -> 'user' -> 'is_anonymous' is distinct from 'true'::pg_catalog.jsonb
     and (
           event -> 'user' -> 'app_metadata' ->> 'provider' = 'google'
        or event -> 'user' -> 'app_metadata' -> 'password_unset' = 'true'::pg_catalog.jsonb
         )
    then '{}'::pg_catalog.jsonb
    else pg_catalog.jsonb_build_object(
           'error', pg_catalog.jsonb_build_object(
             'http_code', 403,
             'message', 'Signups are not available through this method.'
           )
         )
  end;
$$;

revoke all on function public.auth_before_user_created(jsonb)
  from public, anon, authenticated, service_role;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.auth_before_user_created(jsonb) to supabase_auth_admin;

do $$
declare
  v_fn regprocedure := 'public.auth_before_user_created(jsonb)'::regprocedure;
  v_owner oid;
  v_prosecdef boolean;
  v_proconfig text[];
  v_proacl aclitem[];
  v_rettype regtype;
  v_retset boolean;
  v_src text;
  v_extra_grantees text;
  v_refusal jsonb := jsonb_build_object(
    'error', jsonb_build_object(
      'http_code', 403,
      'message', 'Signups are not available through this method.'
    )
  );
  v_case record;
  v_answer jsonb;
begin
  select p.proowner, p.prosecdef, p.proconfig, p.proacl,
         p.prorettype::regtype, p.proretset, p.prosrc
    into v_owner, v_prosecdef, v_proconfig, v_proacl,
         v_rettype, v_retset, v_src
    from pg_proc p
   where p.oid = v_fn;

  -- 1. SECURITY INVOKER, an empty search_path, one jsonb value back.
  if v_prosecdef is distinct from false then
    raise exception '%: expected SECURITY INVOKER', v_fn;
  end if;
  if v_proconfig is null or not ('search_path=""' = any(v_proconfig)) then
    raise exception '%: expected an empty search_path, found %', v_fn, v_proconfig;
  end if;
  if v_rettype <> 'jsonb'::regtype or v_retset is distinct from false then
    raise exception '%: expected to return one jsonb value', v_fn;
  end if;

  -- 2. Its body names no users table of the auth schema (the pattern the
  --    lookup file's closing check uses).
  if v_src ~* '"?\mauth"?\s*\.\s*"?users\M' then
    raise exception '%: its body names the auth users table', v_fn;
  end if;

  -- 3. EXECUTE is held by the owner and supabase_auth_admin only.
  if v_proacl is null then
    raise exception '%: the default ACL grants EXECUTE to PUBLIC', v_fn;
  end if;
  select string_agg(coalesce(r.rolname, 'PUBLIC'), ', ')
    into v_extra_grantees
    from aclexplode(v_proacl) a
    left join pg_roles r on r.oid = a.grantee
   where a.privilege_type = 'EXECUTE'
     and a.grantee <> v_owner
     and coalesce(r.rolname, '') <> 'supabase_auth_admin';
  if v_extra_grantees is not null then
    raise exception '%: EXECUTE is held beyond its owner and supabase_auth_admin: %',
      v_fn, v_extra_grantees;
  end if;
  if has_function_privilege('anon', v_fn, 'EXECUTE')
     or has_function_privilege('authenticated', v_fn, 'EXECUTE')
     or has_function_privilege('service_role', v_fn, 'EXECUTE') then
    raise exception '%: anon, authenticated or service_role can execute it', v_fn;
  end if;

  -- 4. The Auth server's role can reach and call it.
  if not has_schema_privilege('supabase_auth_admin', 'public', 'USAGE') then
    raise exception 'supabase_auth_admin lacks USAGE on schema public';
  end if;
  if not has_function_privilege('supabase_auth_admin', v_fn, 'EXECUTE') then
    raise exception '%: supabase_auth_admin lacks EXECUTE', v_fn;
  end if;

  -- 5. The answers. Allowed events get an empty object; every other event
  --    gets exactly the refusal.
  for v_case in
    select c.label, c.event, c.allowed
      from (values
        ('first google sign-in',
         '{"user":{"is_anonymous":false,"app_metadata":{"provider":"google","providers":["google"]}}}'::jsonb,
         true),
        ('signup route creation',
         '{"user":{"app_metadata":{"provider":"email","providers":["email"],"password_unset":true}}}'::jsonb,
         true),
        ('email signup through the browser key',
         '{"user":{"is_anonymous":false,"app_metadata":{"provider":"email","providers":["email"]}}}'::jsonb,
         false),
        ('mark false',
         '{"user":{"app_metadata":{"provider":"email","password_unset":false}}}'::jsonb,
         false),
        ('mark as a string',
         '{"user":{"app_metadata":{"provider":"email","password_unset":"true"}}}'::jsonb,
         false),
        ('mark in user_metadata',
         '{"user":{"app_metadata":{"provider":"email"},"user_metadata":{"password_unset":true}}}'::jsonb,
         false),
        ('anonymous sign-in',
         '{"user":{"is_anonymous":true,"app_metadata":{"provider":"anonymous"}}}'::jsonb,
         false),
        ('anonymous with the google provider',
         '{"user":{"is_anonymous":true,"app_metadata":{"provider":"google"}}}'::jsonb,
         false),
        ('anonymous with the mark',
         '{"user":{"is_anonymous":true,"app_metadata":{"password_unset":true}}}'::jsonb,
         false),
        ('another provider',
         '{"user":{"app_metadata":{"provider":"github","providers":["github"]}}}'::jsonb,
         false),
        ('provider in another case',
         '{"user":{"app_metadata":{"provider":"Google"}}}'::jsonb,
         false),
        ('google only among providers',
         '{"user":{"app_metadata":{"provider":"email","providers":["email","google"]}}}'::jsonb,
         false),
        ('provider at the top level',
         '{"app_metadata":{"provider":"google"}}'::jsonb,
         false),
        ('empty object', '{}'::jsonb, false),
        ('array', '[]'::jsonb, false),
        ('json null', 'null'::jsonb, false),
        ('sql null', null::jsonb, false)
      ) as c(label, event, allowed)
  loop
    v_answer := public.auth_before_user_created(v_case.event);
    if v_case.allowed then
      if v_answer is distinct from '{}'::jsonb then
        raise exception '%: % should be allowed, answered %', v_fn, v_case.label, v_answer;
      end if;
    elsif v_answer is distinct from v_refusal then
      raise exception '%: % should be refused, answered %', v_fn, v_case.label, v_answer;
    end if;
  end loop;
end
$$;

commit;
