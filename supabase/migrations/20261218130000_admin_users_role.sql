-- Migration: an administrator's role, and a function that tells a signed-in
-- user their own role
-- Date: 2026-12-18
--
-- Purpose: this file leaves public.admin_users and one new function in this
-- state:
--   admin_users.role  text, not null, one of 'operator' and 'executive',
--             default 'executive'. An operator may use every part of the
--             monitoring room; an executive may not read the cron run
--             details. The default is the narrower role, so a row added
--             without a role never gains the wider one. Rows that exist when
--             the file is applied get the default; set the operator's row by
--             hand right after applying, before the code that reads the role
--             is deployed (see Order).
--   public.admin_role_self()  returns the role of the user whose session
--             calls it (auth.uid()), or null when that user has no row. It
--             takes no argument, so it names no other user, and reads one
--             column of one row. SECURITY DEFINER, owned by the owner of
--             admin_users, with an empty search_path. Only authenticated may
--             execute it; PUBLIC, anon and service_role may not. The page
--             middleware calls it under the user's own session to decide
--             whether an /admin page is served.
-- admin_users itself stays as it is: row level security on, no policy, and
-- no table or column privilege for PUBLIC, anon or authenticated. The
-- closing block asserts that, so the role is readable only through the
-- function.
--
-- The opening DO block checks the state before anything changes: the table
-- and its key are as expected, and the column, its check and the function are
-- each either absent or exactly what this file writes. For the function that
-- means: no argument, a single text result, SQL, STABLE, not STRICT, not
-- LEAKPROOF, PARALLEL UNSAFE, SECURITY DEFINER, the empty search_path and the
-- same body (compared by the md5 of its text with carriage returns removed);
-- its cost and row estimate are not compared, and its owner and privileges
-- are set again below. No other function named public.admin_role_self may
-- exist. Anything else stops the file before
-- it changes anything: then look at what changed the table or the function;
-- do not widen this file to make it pass.
--
-- The closing DO block checks the end state and rolls the whole file back if
-- it does not hold: the column and its check by definition; the function's
-- signature, return type, volatility, STRICT, LEAKPROOF and PARALLEL marks,
-- SECURITY DEFINER, owner, search_path and body, and that it is the only
-- function of that name; the function's
-- ACL item by item, grant option included; and the table's row level
-- security, policies and privileges. The body's md5 is checked at both ends,
-- so a wrong constant fails the first application, not only a later one.
--
-- Running it again: the opening block accepts what this file wrote, the
-- column and the function are left or replaced with the same definition, the
-- privileges are revoked and granted again, and the closing block passes.
--
-- Order: the code that reads the role (the admin API's membership check and
-- the page middleware's /admin check) refuses every administrator against a
-- database without this file: every admin API call answers 403 and every
-- /admin page 503. Apply the file, then set the operator's row, then deploy
-- that code. Whether it is applied is live state.
--
-- To reverse it (after the code that reads the role is reverted and deployed
-- everywhere this database is used; this deletes every row's role):
--   begin;
--   drop function if exists public.admin_role_self();
--   alter table public.admin_users drop constraint if exists admin_users_role_check;
--   alter table public.admin_users drop column if exists role;
--   commit;

begin;

set local lock_timeout = '5s';
set local search_path = '';

-- The state before any change.
do $$
declare
  v_table regclass := to_regclass('public.admin_users');
  v_type text;
  v_pk text;
  v_role_type text;
  v_role_notnull boolean;
  v_role_default text;
  v_check text;
  v_fn oid := to_regprocedure('public.admin_role_self()');
begin
  if v_table is null then
    raise exception 'public.admin_users does not exist';
  end if;

  select format_type(a.atttypid, a.atttypmod) into v_type
    from pg_attribute a
   where a.attrelid = v_table and a.attname = 'user_id' and not a.attisdropped;
  if v_type is distinct from 'uuid' then
    raise exception 'public.admin_users.user_id is not uuid (found %)', coalesce(v_type, 'no column');
  end if;

  select pg_get_constraintdef(k.oid) into v_pk
    from pg_constraint k
   where k.conrelid = v_table and k.contype = 'p';
  if v_pk is distinct from 'PRIMARY KEY (user_id)' then
    raise exception 'public.admin_users: unexpected primary key: %', coalesce(v_pk, 'none');
  end if;

  if to_regprocedure('auth.uid()') is null then
    raise exception 'auth.uid() does not exist';
  end if;

  -- The role column: absent, or exactly what this file writes.
  select format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid)
    into v_role_type, v_role_notnull, v_role_default
    from pg_attribute a
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
   where a.attrelid = v_table and a.attname = 'role' and not a.attisdropped;
  if found and (
       v_role_type is distinct from 'text'
       or v_role_notnull is distinct from true
       or v_role_default is distinct from '''executive''::text'
     ) then
    raise exception 'public.admin_users.role is not the column this file writes: % % %',
      v_role_type, v_role_notnull, coalesce(v_role_default, 'no default');
  end if;

  -- Its check: absent, or exactly what this file writes.
  select pg_get_constraintdef(k.oid) into v_check
    from pg_constraint k
   where k.conrelid = v_table and k.conname = 'admin_users_role_check';
  if v_check is not null
     and v_check is distinct from
       'CHECK ((role = ANY (ARRAY[''operator''::text, ''executive''::text])))' then
    raise exception 'public.admin_users: admin_users_role_check is not the check this file writes: %', v_check;
  end if;

  -- The function: absent, or exactly the definition this file writes.
  if v_fn is not null and not exists (
    select 1
      from pg_proc p
      join pg_language l on l.oid = p.prolang
     where p.oid = v_fn
       and p.prokind = 'f'
       and p.pronargs = 0
       and p.prorettype = 'text'::regtype
       and not p.proretset
       and l.lanname = 'sql'
       and p.provolatile = 's'
       and not p.proisstrict
       and not p.proleakproof
       and p.proparallel = 'u'
       and p.prosecdef
       and p.proconfig = array['search_path=""']
       and md5(replace(p.prosrc, E'\r', '')) = 'ad578728b871f2c91ea407413c7c9db5'
  ) then
    raise exception 'public.admin_role_self() exists and is not the function this file writes';
  end if;

  -- No other function of that name, whatever its arguments.
  if exists (
    select 1 from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname = 'admin_role_self'
       and p.oid is distinct from v_fn
  ) then
    raise exception 'public.admin_role_self: a function of that name with other arguments exists';
  end if;
end
$$;

alter table public.admin_users
  add column if not exists role text not null default 'executive';

alter table public.admin_users drop constraint if exists admin_users_role_check;
alter table public.admin_users add constraint admin_users_role_check
  check (role in ('operator', 'executive'));

create or replace function public.admin_role_self()
returns text
language sql
stable
security definer
set search_path = ''
as $fn$
  select a.role
    from public.admin_users a
   where a.user_id = auth.uid()
$fn$;

-- The function is owned by the owner of the table it reads.
do $$
declare
  v_owner text;
begin
  select r.rolname into v_owner
    from pg_class c
    join pg_roles r on r.oid = c.relowner
   where c.oid = 'public.admin_users'::regclass;
  execute format('alter function public.admin_role_self() owner to %I', v_owner);
end
$$;

revoke all on function public.admin_role_self() from public, anon, authenticated, service_role;
grant execute on function public.admin_role_self() to authenticated;

comment on function public.admin_role_self() is
  'The role in admin_users of the user whose session calls it, or null. Executable by authenticated only.';

do $$
declare
  v_table regclass := 'public.admin_users'::regclass;
  v_fn regprocedure := 'public.admin_role_self()'::regprocedure;
  v_role_type text;
  v_role_notnull boolean;
  v_role_default text;
  v_check text;
  v_found text;
  v_rls boolean;
  v_policies integer;
  v_table_owner oid;
  v_fn_owner oid;
  v_fn_secdef boolean;
  v_fn_volatile "char";
  v_fn_rettype oid;
  v_fn_config text[];
  v_fn_lang text;
  v_fn_nargs integer;
  v_fn_retset boolean;
  v_fn_body_md5 text;
  v_fn_others integer;
  v_fn_strict boolean;
  v_fn_leakproof boolean;
  v_fn_parallel "char";
begin
  -- 1. The column and its check, by definition.
  select format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid)
    into v_role_type, v_role_notnull, v_role_default
    from pg_attribute a
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
   where a.attrelid = v_table and a.attname = 'role' and not a.attisdropped;
  if v_role_type is distinct from 'text'
     or v_role_notnull is distinct from true
     or v_role_default is distinct from '''executive''::text' then
    raise exception 'public.admin_users.role: unexpected column: % % %',
      coalesce(v_role_type, 'none'), v_role_notnull, coalesce(v_role_default, 'no default');
  end if;

  select pg_get_constraintdef(k.oid) into v_check
    from pg_constraint k
   where k.conrelid = v_table
     and k.conname = 'admin_users_role_check'
     and k.contype = 'c'
     and k.convalidated;
  if v_check is distinct from
     'CHECK ((role = ANY (ARRAY[''operator''::text, ''executive''::text])))' then
    raise exception 'public.admin_users: unexpected role check: %', coalesce(v_check, 'none');
  end if;

  -- 2. The function: no arguments, returns a single text, stable, SECURITY
  --    DEFINER, SQL, an empty search_path, this file's body, owned by the
  --    table's owner, and the only function of its name.
  select c.relowner into v_table_owner from pg_class c where c.oid = v_table;
  select p.proowner, p.prosecdef, p.provolatile, p.prorettype, p.proconfig, l.lanname,
         p.pronargs, p.proretset, md5(replace(p.prosrc, E'\r', '')),
         p.proisstrict, p.proleakproof, p.proparallel
    into v_fn_owner, v_fn_secdef, v_fn_volatile, v_fn_rettype, v_fn_config, v_fn_lang,
         v_fn_nargs, v_fn_retset, v_fn_body_md5,
         v_fn_strict, v_fn_leakproof, v_fn_parallel
    from pg_proc p
    join pg_language l on l.oid = p.prolang
   where p.oid = v_fn;
  if v_fn_strict is distinct from false then
    raise exception 'public.admin_role_self(): STRICT';
  end if;
  if v_fn_leakproof is distinct from false then
    raise exception 'public.admin_role_self(): LEAKPROOF';
  end if;
  if v_fn_parallel is distinct from 'u' then
    raise exception 'public.admin_role_self(): not PARALLEL UNSAFE (found %)', v_fn_parallel;
  end if;
  if v_fn_nargs is distinct from 0 or v_fn_retset is distinct from false then
    raise exception 'public.admin_role_self(): takes arguments or returns a set';
  end if;
  if v_fn_body_md5 is distinct from 'ad578728b871f2c91ea407413c7c9db5' then
    raise exception 'public.admin_role_self(): body is not the one this file writes (md5 %)',
      coalesce(v_fn_body_md5, 'none');
  end if;
  select count(*) into v_fn_others
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname = 'admin_role_self'
     and p.oid <> v_fn;
  if v_fn_others <> 0 then
    raise exception 'public.admin_role_self: % other functions of that name exist', v_fn_others;
  end if;
  if v_fn_owner is distinct from v_table_owner then
    raise exception 'public.admin_role_self(): owner % is not the owner of admin_users %',
      v_fn_owner::regrole, v_table_owner::regrole;
  end if;
  if v_fn_secdef is distinct from true then
    raise exception 'public.admin_role_self(): not SECURITY DEFINER';
  end if;
  if v_fn_volatile is distinct from 's' then
    raise exception 'public.admin_role_self(): not STABLE (found %)', v_fn_volatile;
  end if;
  if v_fn_rettype is distinct from 'text'::regtype::oid then
    raise exception 'public.admin_role_self(): does not return text';
  end if;
  if v_fn_lang is distinct from 'sql' then
    raise exception 'public.admin_role_self(): not an SQL function (found %)', v_fn_lang;
  end if;
  if v_fn_config is distinct from array['search_path=""'] then
    raise exception 'public.admin_role_self(): unexpected settings: %', coalesce(v_fn_config::text, 'none');
  end if;

  -- 3. The function's ACL, item by item with grant option: besides its
  --    owner, exactly authenticated holds EXECUTE, without grant option.
  select string_agg(
           format('%s/%s/%s',
                  case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end,
                  a.privilege_type, a.is_grantable::text),
           ', ' order by a.grantee, a.privilege_type)
    into v_found
    from pg_proc p,
         lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
   where p.oid = v_fn
     and a.grantee <> p.proowner;
  if v_found is distinct from 'authenticated/EXECUTE/false' then
    raise exception 'public.admin_role_self(): unexpected privileges: %', coalesce(v_found, 'none');
  end if;

  -- 4. The table: row level security on, no policy, and no table or column
  --    privilege for PUBLIC, anon or authenticated.
  select c.relrowsecurity into v_rls from pg_class c where c.oid = v_table;
  if v_rls is distinct from true then
    raise exception 'public.admin_users: row level security is not enabled';
  end if;
  select count(*) into v_policies from pg_policy p where p.polrelid = v_table;
  if v_policies <> 0 then
    raise exception 'public.admin_users: % policies exist; expected none', v_policies;
  end if;
  select string_agg(
           format('%s/%s/%s',
                  case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end,
                  a.privilege_type, a.is_grantable::text),
           ', ' order by a.grantee, a.privilege_type)
    into v_found
    from pg_class c,
         lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
   where c.oid = v_table
     and (a.grantee = 0
          or a.grantee = 'anon'::regrole::oid
          or a.grantee = 'authenticated'::regrole::oid);
  if v_found is not null then
    raise exception 'public.admin_users: client roles hold table privileges: %', v_found;
  end if;
  if has_any_column_privilege('anon', v_table, 'SELECT,INSERT,UPDATE,REFERENCES')
     or has_any_column_privilege('authenticated', v_table, 'SELECT,INSERT,UPDATE,REFERENCES') then
    raise exception 'public.admin_users: anon or authenticated holds a column privilege';
  end if;
end
$$;

commit;
