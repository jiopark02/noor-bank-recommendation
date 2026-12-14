-- Migration: the settings a user chose for the finance engine
-- Date: 2026-12-06
--
-- Purpose: one row per Auth user who chose a safety floor, the amount the
-- safe-to-spend figure always keeps back. A user without a row has chosen
-- nothing, and the engine's own default applies. Two functions write the
-- table, each in one statement:
--
--   user_engine_settings_set    stores the floor for the user, replacing an
--                               earlier one, and sets updated_at to the
--                               database's clock. 'saved'.
--   user_engine_settings_clear  deletes the user's row, so the engine's
--                               default applies again. 'cleared', whether or
--                               not a row existed.
--
-- What a row holds: the user id, the floor in integer cents, and when it was
-- last set. The floor is 0 or more and at most 1000000000 cents: the engine
-- adds the floor to other amounts and refuses an answer outside the safe
-- integer range, so the limit keeps the floor's own share of that range
-- small, and it fits the column's type. The application holds the same limit
-- and refuses a larger value before it calls; the table's check is the last
-- word. A function refuses a null argument with SQLSTATE 22023 rather than
-- deciding on it.
--
-- Access: service role only. RLS is on with no policies; every privilege on
-- the table and EXECUTE on the functions is revoked from PUBLIC, anon and
-- authenticated. service_role is granted exactly what the functions, the
-- application's read and the account export use on the table (SELECT, INSERT,
-- UPDATE, DELETE), and EXECUTE on the two functions. The functions are
-- SECURITY INVOKER with an empty search_path, so they run with the caller's
-- privileges. The DO block checks the end state by property and rolls the
-- file back unless every property holds.
--
-- Deletion: user_id cascades from auth.users, so deleting the Auth user
-- removes its row. The cascade runs as the table's owner, which keeps DELETE.
--
-- Running it again: every statement is idempotent, rows are kept, and the DO
-- block passes. The table is the one object this file does not replace: a
-- table of this name that existed before is kept as it was, so the DO block
-- compares its columns, its primary key, its foreign key and the definition
-- of its range check with what this file creates, and refuses any other
-- shape.
--
-- Order: the application answers a failed read of this table with an error
-- rather than computing with the default, and the account export reads this
-- table, so this file is applied before the code that reads or writes the
-- table is deployed, and removed only after that code is reverted.
--
-- To reverse it (after the application code that reads and writes the table
-- is reverted and deployed; this deletes every stored floor):
--   drop function if exists public.user_engine_settings_clear(uuid);
--   drop function if exists public.user_engine_settings_set(uuid, integer);
--   drop table if exists public.user_engine_settings;

begin;

set local lock_timeout = '5s';

create table if not exists public.user_engine_settings (
  user_id              uuid primary key references auth.users(id) on delete cascade,
  cushion_floor_cents  integer not null,
  updated_at           timestamptz not null default now(),
  constraint user_engine_settings_cushion_floor_range
    check (cushion_floor_cents >= 0 and cushion_floor_cents <= 1000000000)
);

revoke all on table public.user_engine_settings from public, anon, authenticated;
-- A default ACL can hand service_role every table privilege at creation; take
-- them back so it holds only the four the functions, the read and the export
-- use.
revoke all on table public.user_engine_settings from service_role;
grant select, insert, update, delete on table public.user_engine_settings to service_role;
alter table public.user_engine_settings enable row level security;

create or replace function public.user_engine_settings_set(
  p_user_id uuid,
  p_cushion_floor_cents integer
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  if p_user_id is null or p_cushion_floor_cents is null then
    raise exception 'user_engine_settings_set: invalid arguments'
      using errcode = '22023';
  end if;

  -- One statement: the floor and the moment it was set change together. A
  -- value outside the table's range is refused by the table's check.
  insert into public.user_engine_settings as s
    (user_id, cushion_floor_cents, updated_at)
  values
    (p_user_id, p_cushion_floor_cents, pg_catalog.now())
  on conflict (user_id) do update
     set cushion_floor_cents = excluded.cushion_floor_cents,
         updated_at = excluded.updated_at;

  return 'saved';
end
$$;

revoke all on function public.user_engine_settings_set(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.user_engine_settings_set(uuid, integer)
  to service_role;

create or replace function public.user_engine_settings_clear(
  p_user_id uuid
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  if p_user_id is null then
    raise exception 'user_engine_settings_clear: invalid arguments'
      using errcode = '22023';
  end if;

  delete from public.user_engine_settings s
   where s.user_id = p_user_id;

  return 'cleared';
end
$$;

revoke all on function public.user_engine_settings_clear(uuid)
  from public, anon, authenticated;
grant execute on function public.user_engine_settings_clear(uuid)
  to service_role;

do $$
declare
  v_table regclass := 'public.user_engine_settings'::regclass;
  v_fns regprocedure[] := array[
    'public.user_engine_settings_set(uuid, integer)'::regprocedure,
    'public.user_engine_settings_clear(uuid)'::regprocedure
  ];
  v_fn regprocedure;
  v_privileges text[] := array[
    'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'
  ];
  v_remaining text;
  v_rls boolean;
  v_policies integer;
  v_triggers integer;
  v_proacl aclitem[];
  v_prosecdef boolean;
  v_proconfig text[];
  v_fk_ok boolean;
  v_columns text;
  v_checks integer;
  v_check_def text;
  -- The range check as pg_get_constraintdef writes it.
  v_check_expected constant text :=
    'CHECK (((cushion_floor_cents >= 0) AND (cushion_floor_cents <= 1000000000)))';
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
      'public.user_engine_settings: client roles still hold privileges after revoke: %',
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
    raise exception 'public.user_engine_settings: PUBLIC still holds a table privilege';
  end if;

  -- 3. RLS on, no policies, no triggers.
  select c.relrowsecurity into v_rls from pg_class c where c.oid = v_table;
  if v_rls is distinct from true then
    raise exception 'public.user_engine_settings: row level security is not enabled';
  end if;
  select count(*) into v_policies from pg_policy where polrelid = v_table;
  if v_policies <> 0 then
    raise exception 'public.user_engine_settings: expected no policies, found %', v_policies;
  end if;
  select count(*) into v_triggers
    from pg_trigger t
   where t.tgrelid = v_table
     and not t.tgisinternal;
  if v_triggers <> 0 then
    raise exception 'public.user_engine_settings: expected no triggers, found %', v_triggers;
  end if;

  -- 4. service_role reads, inserts, updates and deletes, and holds nothing
  --    else.
  if not has_table_privilege('service_role', v_table, 'SELECT')
     or not has_table_privilege('service_role', v_table, 'INSERT')
     or not has_table_privilege('service_role', v_table, 'UPDATE')
     or not has_table_privilege('service_role', v_table, 'DELETE') then
    raise exception
      'public.user_engine_settings: service_role lacks SELECT, INSERT, UPDATE or DELETE';
  end if;
  select string_agg(p.privilege, ', ')
    into v_remaining
    from unnest(v_privileges) as p(privilege)
   where p.privilege not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
     and has_table_privilege('service_role', v_table, p.privilege);
  if v_remaining is not null then
    raise exception
      'public.user_engine_settings: service_role holds privileges beyond SELECT, INSERT, UPDATE, DELETE: %',
      v_remaining;
  end if;

  -- 5. user_id references auth.users(id) and cascades on delete, and the
  --    owner keeps DELETE so the cascade can run. A table created before
  --    this file, without the key, fails here.
  select exists (
    select 1
      from pg_constraint k
      join pg_attribute a
        on a.attrelid = k.conrelid
       and a.attnum = k.conkey[1]
      join pg_attribute fa
        on fa.attrelid = k.confrelid
       and fa.attnum = k.confkey[1]
     where k.conrelid = v_table
       and k.contype = 'f'
       and cardinality(k.conkey) = 1
       and a.attname = 'user_id'
       and k.confrelid = 'auth.users'::regclass
       and fa.attname = 'id'
       and k.confdeltype = 'c'
  ) into v_fk_ok;
  if not v_fk_ok then
    raise exception
      'public.user_engine_settings: user_id does not reference auth.users(id) with on delete cascade';
  end if;
  if not exists (
    select 1 from pg_class c
     where c.oid = v_table
       and has_table_privilege(c.relowner, v_table, 'DELETE')
  ) then
    raise exception
      'public.user_engine_settings: the table owner lacks DELETE, so the cascade from auth.users would fail';
  end if;

  -- 6. The floor's range is held by the table, compared by definition and
  --    not by name: a check of the same name with another range, or one not
  --    yet validated, fails here, as does a second check on the table.
  select count(*) into v_checks
    from pg_constraint k
   where k.conrelid = v_table
     and k.contype = 'c';
  select pg_get_constraintdef(k.oid) into v_check_def
    from pg_constraint k
   where k.conrelid = v_table
     and k.contype = 'c'
     and k.conname = 'user_engine_settings_cushion_floor_range';
  if v_check_def is distinct from v_check_expected then
    raise exception
      'public.user_engine_settings: the range check on cushion_floor_cents is not the expected one, found: %',
      coalesce(v_check_def, 'none');
  end if;
  if v_checks <> 1 then
    raise exception
      'public.user_engine_settings: expected one check constraint, found %', v_checks;
  end if;

  -- 7. The columns, by name, type and nullability, in order; and user_id
  --    alone is the primary key, which the save's conflict target needs.
  select string_agg(
           format('%s %s%s', a.attname, format_type(a.atttypid, a.atttypmod),
                  case when a.attnotnull then ' not null' else '' end),
           ', ' order by a.attnum)
    into v_columns
    from pg_attribute a
   where a.attrelid = v_table
     and a.attnum > 0
     and not a.attisdropped;
  if v_columns is distinct from
     'user_id uuid not null, cushion_floor_cents integer not null, updated_at timestamp with time zone not null' then
    raise exception
      'public.user_engine_settings: unexpected columns, found: %', coalesce(v_columns, 'none');
  end if;
  if not exists (
    select 1
      from pg_index i
      join pg_attribute a
        on a.attrelid = i.indrelid
       and a.attnum = i.indkey[0]
     where i.indrelid = v_table
       and i.indisprimary
       and i.indnkeyatts = 1
       and a.attname = 'user_id'
  ) then
    raise exception 'public.user_engine_settings: user_id is not the primary key';
  end if;

  -- 8. Each function: no EXECUTE for anon, authenticated or PUBLIC, EXECUTE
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
