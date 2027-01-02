-- Migration: operating switches, a record of every change to them, and the
-- one function a visitor may call to learn whether the app is stopped
-- Date: 2026-12-18
--
-- Purpose: this file leaves the database with two tables and two functions in
-- this state.
--
--   public.ops_switches  one row per switch, exactly these keys: app,
--             signup_email, chat, bank_connect, cron_summarize,
--             cron_extract_facts, cron_prune. stopped says whether the switch
--             is on; updated_at says when it last changed. A row is created
--             here with stopped = false and never again: re-running the file
--             leaves every existing row as it is. No row can be inserted or
--             deleted by the application's role.
--   public.ops_switch_events  one row per press of a switch: the key, the
--             new value, a reason of 5 to 500 characters, the role of the
--             person who pressed ('operator', 'executive', or 'sql' for a
--             press made in the SQL editor), that person's user id when there
--             is one, and the time. The user id has no foreign key, so a
--             record outlives the account. Rows are only added: the
--             application's role has no UPDATE or DELETE on the table, and no
--             retention is applied.
--   public.ops_switch_set(p_key, p_stopped, p_reason, p_actor, p_actor_role)
--             changes one switch and records the press in one transaction.
--             SECURITY INVOKER with an empty search_path, so it runs with the
--             caller's privileges; only service_role may execute it. A key
--             outside the seven, a null value, a reason outside 5 to 500
--             characters once trimmed, or a role outside the three is refused
--             with SQLSTATE 22023 and changes nothing. A press that does not
--             change the value is recorded too.
--   public.ops_app_stopped()  returns whether the 'app' switch is stopped,
--             and nothing else: it names no argument, no other switch, no
--             reason and no person. SECURITY DEFINER, owned by the owner of
--             ops_switches, with an empty search_path. anon and authenticated
--             may execute it, so the page middleware can call it with the
--             browser key and no session; PUBLIC and service_role may not.
--
-- Access to both tables: service role only. Row level security is on with no
-- policy, and PUBLIC, anon and authenticated hold no table or column
-- privilege. service_role holds SELECT and UPDATE on ops_switches, and SELECT
-- and INSERT on ops_switch_events, and nothing more. Neither table is part of
-- the account export.
--
-- The closing DO block checks the end state and rolls the whole file back if
-- it does not hold: the tables' kind, columns, primary keys, checks (by
-- refusing a value each must refuse), row level security, policies, triggers
-- and privileges; the seven rows; and, for each function, its kind,
-- language, volatility, SECURITY mode, search_path, owner, body (by md5 of its
-- text with carriage returns removed), the privileges it grants item by item,
-- and that it is the only function of its name. A table of one of these names
-- that exists in another shape fails the file. Running the file again over
-- its own objects passes.
--
-- Order: code that reads these objects fails against a database without this
-- file: the monitoring room's switch calls answer 500, and the page
-- middleware's read fails and leaves every page as it is. A press made before
-- the file is applied does not exist. Whether the file is applied is live
-- state.
--
-- To reverse it (after the code that reads these objects is reverted and
-- deployed everywhere this database is used; this deletes every switch and
-- every record of a press):
--   begin;
--   drop function if exists public.ops_app_stopped();
--   drop function if exists public.ops_switch_set(text, boolean, text, uuid, text);
--   drop table if exists public.ops_switch_events;
--   drop table if exists public.ops_switches;
--   commit;

begin;

set local lock_timeout = '5s';

create table if not exists public.ops_switches (
  key         text not null,
  stopped     boolean not null default false,
  updated_at  timestamptz not null default now(),
  constraint ops_switches_pkey primary key (key),
  constraint ops_switches_key_check check (key in (
    'app', 'signup_email', 'chat', 'bank_connect',
    'cron_summarize', 'cron_extract_facts', 'cron_prune'
  ))
);

create table if not exists public.ops_switch_events (
  id             uuid not null default gen_random_uuid(),
  switch_key     text not null,
  stopped        boolean not null,
  reason         text not null,
  actor_user_id  uuid,
  actor_role     text not null,
  created_at     timestamptz not null default now(),
  constraint ops_switch_events_pkey primary key (id),
  constraint ops_switch_events_key_check check (switch_key in (
    'app', 'signup_email', 'chat', 'bank_connect',
    'cron_summarize', 'cron_extract_facts', 'cron_prune'
  )),
  constraint ops_switch_events_reason_check
    check (char_length(reason) between 5 and 500),
  constraint ops_switch_events_role_check
    check (actor_role in ('operator', 'executive', 'sql'))
);

create index if not exists ops_switch_events_created_at_idx
  on public.ops_switch_events (created_at desc);

alter table public.ops_switches enable row level security;
alter table public.ops_switch_events enable row level security;

revoke all on table public.ops_switches from public, anon, authenticated, service_role;
revoke all on table public.ops_switch_events from public, anon, authenticated, service_role;
grant select, update on table public.ops_switches to service_role;
grant select, insert on table public.ops_switch_events to service_role;

insert into public.ops_switches (key) values
  ('app'),
  ('signup_email'),
  ('chat'),
  ('bank_connect'),
  ('cron_summarize'),
  ('cron_extract_facts'),
  ('cron_prune')
on conflict (key) do nothing;

create or replace function public.ops_switch_set(
  p_key text,
  p_stopped boolean,
  p_reason text,
  p_actor uuid,
  p_actor_role text
)
returns void
language plpgsql
volatile
security invoker
set search_path = ''
as $fn$
declare
  v_reason text := pg_catalog.btrim(p_reason);
  v_updated integer;
begin
  if p_key is null
     or p_key not in ('app', 'signup_email', 'chat', 'bank_connect',
                      'cron_summarize', 'cron_extract_facts', 'cron_prune')
     or p_stopped is null
     or v_reason is null
     or pg_catalog.char_length(v_reason) not between 5 and 500
     or p_actor_role is null
     or p_actor_role not in ('operator', 'executive', 'sql') then
    raise exception 'ops_switch_set: invalid arguments'
      using errcode = '22023';
  end if;

  update public.ops_switches
     set stopped = p_stopped,
         updated_at = pg_catalog.now()
   where key = p_key;
  get diagnostics v_updated = row_count;
  if v_updated <> 1 then
    raise exception 'ops_switch_set: no such switch'
      using errcode = '22023';
  end if;

  insert into public.ops_switch_events
    (switch_key, stopped, reason, actor_user_id, actor_role)
  values (p_key, p_stopped, v_reason, p_actor, p_actor_role);
end
$fn$;

create or replace function public.ops_app_stopped()
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select s.stopped
    from public.ops_switches s
   where s.key = 'app'
$fn$;

-- The definer function is owned by the owner of the table it reads.
do $$
declare
  v_owner text;
begin
  select r.rolname into v_owner
    from pg_class c
    join pg_roles r on r.oid = c.relowner
   where c.oid = 'public.ops_switches'::regclass;
  execute format('alter function public.ops_app_stopped() owner to %I', v_owner);
  execute format(
    'alter function public.ops_switch_set(text, boolean, text, uuid, text) owner to %I',
    v_owner);
end
$$;

revoke all on function public.ops_switch_set(text, boolean, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.ops_switch_set(text, boolean, text, uuid, text)
  to service_role;

revoke all on function public.ops_app_stopped()
  from public, anon, authenticated, service_role;
grant execute on function public.ops_app_stopped() to anon, authenticated;

comment on function public.ops_app_stopped() is
  'Whether the app switch is stopped. No argument, nothing else is returned. Executable by anon and authenticated only.';
comment on function public.ops_switch_set(text, boolean, text, uuid, text) is
  'Changes one operating switch and records the press in one transaction. Executable by service_role only.';

do $$
declare
  v_switches regclass := 'public.ops_switches'::regclass;
  v_events regclass := 'public.ops_switch_events'::regclass;
  v_set regprocedure := 'public.ops_switch_set(text, boolean, text, uuid, text)'::regprocedure;
  v_app regprocedure := 'public.ops_app_stopped()'::regprocedure;
  v_tbl regclass;
  v_found text;
  v_flag boolean;
  v_count integer;
  v_owner oid;
  v_switches_owner oid;
  v_default text;
  v_fn regprocedure;
  v_md5 text;
begin
  select c.relowner into v_switches_owner from pg_class c where c.oid = v_switches;

  foreach v_tbl in array array[v_switches, v_events] loop
    -- 1. An ordinary table, not inherited, not partitioned, with no trigger.
    select c.relkind::text, c.relrowsecurity
      into v_found, v_flag
      from pg_class c where c.oid = v_tbl;
    if v_found is distinct from 'r' then
      raise exception '%: not an ordinary table (relkind %)', v_tbl, v_found;
    end if;
    if v_flag is distinct from true then
      raise exception '%: row level security is not enabled', v_tbl;
    end if;
    select count(*) into v_count
      from pg_inherits i where i.inhrelid = v_tbl or i.inhparent = v_tbl;
    if v_count <> 0 then
      raise exception '%: has an inheritance or partition link', v_tbl;
    end if;
    select count(*) into v_count
      from pg_trigger t where t.tgrelid = v_tbl and not t.tgisinternal;
    if v_count <> 0 then
      raise exception '%: has % triggers', v_tbl, v_count;
    end if;

    -- 2. No policy, no privilege for PUBLIC, anon or authenticated at table
    --    or column level.
    select count(*) into v_count from pg_policy p where p.polrelid = v_tbl;
    if v_count <> 0 then
      raise exception '%: % policies exist; expected none', v_tbl, v_count;
    end if;
    select string_agg(
             format('%s/%s',
                    case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end,
                    a.privilege_type),
             ', ')
      into v_found
      from pg_class c,
           lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
     where c.oid = v_tbl
       and (a.grantee = 0
            or a.grantee = 'anon'::regrole::oid
            or a.grantee = 'authenticated'::regrole::oid);
    if v_found is not null then
      raise exception '%: client roles hold table privileges: %', v_tbl, v_found;
    end if;
    if has_any_column_privilege('anon', v_tbl, 'SELECT,INSERT,UPDATE,REFERENCES')
       or has_any_column_privilege('authenticated', v_tbl, 'SELECT,INSERT,UPDATE,REFERENCES') then
      raise exception '%: anon or authenticated holds a column privilege', v_tbl;
    end if;
  end loop;

  -- 3. Columns, by name, type and nullability, in order.
  select string_agg(format('%s %s %s', a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull::text),
                    ',' order by a.attnum)
    into v_found
    from pg_attribute a
   where a.attrelid = v_switches and a.attnum > 0 and not a.attisdropped;
  if v_found is distinct from
     'key text true,stopped boolean true,updated_at timestamp with time zone true' then
    raise exception 'public.ops_switches: unexpected columns: %', v_found;
  end if;
  select pg_get_expr(d.adbin, d.adrelid) into v_default
    from pg_attrdef d
    join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
   where d.adrelid = v_switches and a.attname = 'stopped';
  if v_default is distinct from 'false' then
    raise exception 'public.ops_switches.stopped: unexpected default: %', coalesce(v_default, 'none');
  end if;

  select string_agg(format('%s %s %s', a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull::text),
                    ',' order by a.attnum)
    into v_found
    from pg_attribute a
   where a.attrelid = v_events and a.attnum > 0 and not a.attisdropped;
  if v_found is distinct from
     'id uuid true,switch_key text true,stopped boolean true,reason text true,actor_user_id uuid false,actor_role text true,created_at timestamp with time zone true' then
    raise exception 'public.ops_switch_events: unexpected columns: %', v_found;
  end if;

  -- 4. Primary keys, and no foreign key on either table.
  select pg_get_constraintdef(k.oid) into v_found
    from pg_constraint k where k.conrelid = v_switches and k.contype = 'p';
  if v_found is distinct from 'PRIMARY KEY (key)' then
    raise exception 'public.ops_switches: unexpected primary key: %', coalesce(v_found, 'none');
  end if;
  select pg_get_constraintdef(k.oid) into v_found
    from pg_constraint k where k.conrelid = v_events and k.contype = 'p';
  if v_found is distinct from 'PRIMARY KEY (id)' then
    raise exception 'public.ops_switch_events: unexpected primary key: %', coalesce(v_found, 'none');
  end if;
  select count(*) into v_count
    from pg_constraint k
   where k.conrelid in (v_switches, v_events) and k.contype = 'f';
  if v_count <> 0 then
    raise exception 'ops switch tables: % foreign keys exist; expected none', v_count;
  end if;

  -- 5. The checks, by refusing what each must refuse. Each attempt is undone
  --    by its own sub-block whatever it does.
  begin
    insert into public.ops_switches (key) values ('not_a_switch');
    raise exception 'public.ops_switches: a key outside the seven was accepted';
  exception when check_violation then
    null;
  end;
  begin
    insert into public.ops_switch_events (switch_key, stopped, reason, actor_role)
    values ('not_a_switch', true, 'long enough', 'sql');
    raise exception 'public.ops_switch_events: a key outside the seven was accepted';
  exception when check_violation then
    null;
  end;
  begin
    insert into public.ops_switch_events (switch_key, stopped, reason, actor_role)
    values ('app', true, 'four', 'sql');
    raise exception 'public.ops_switch_events: a reason of 4 characters was accepted';
  exception when check_violation then
    null;
  end;
  begin
    insert into public.ops_switch_events (switch_key, stopped, reason, actor_role)
    values ('app', true, repeat('x', 501), 'sql');
    raise exception 'public.ops_switch_events: a reason of 501 characters was accepted';
  exception when check_violation then
    null;
  end;
  begin
    insert into public.ops_switch_events (switch_key, stopped, reason, actor_role)
    values ('app', true, 'long enough', 'someone');
    raise exception 'public.ops_switch_events: a role outside the three was accepted';
  exception when check_violation then
    null;
  end;

  -- 6. Exactly the seven rows.
  select string_agg(s.key, ',' order by s.key collate "C") into v_found
    from public.ops_switches s;
  if v_found is distinct from
     'app,bank_connect,chat,cron_extract_facts,cron_prune,cron_summarize,signup_email' then
    raise exception 'public.ops_switches: unexpected rows: %', coalesce(v_found, 'none');
  end if;

  -- 7. service_role holds exactly what the application uses.
  select string_agg(
           format('%s/%s/%s',
                  case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end,
                  a.privilege_type, a.is_grantable::text),
           ', ' order by
             case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end,
             a.privilege_type)
    into v_found
    from pg_class c,
         lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
   where c.oid = v_switches and a.grantee <> c.relowner;
  if v_found is distinct from 'service_role/SELECT/false, service_role/UPDATE/false' then
    raise exception 'public.ops_switches: unexpected privileges: %', coalesce(v_found, 'none');
  end if;
  select string_agg(
           format('%s/%s/%s',
                  case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end,
                  a.privilege_type, a.is_grantable::text),
           ', ' order by
             case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end,
             a.privilege_type)
    into v_found
    from pg_class c,
         lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
   where c.oid = v_events and a.grantee <> c.relowner;
  if v_found is distinct from 'service_role/INSERT/false, service_role/SELECT/false' then
    raise exception 'public.ops_switch_events: unexpected privileges: %', coalesce(v_found, 'none');
  end if;

  -- 8. The two functions.
  foreach v_fn in array array[v_set, v_app] loop
    select p.proowner, md5(replace(p.prosrc, E'\r', ''))
      into v_owner, v_md5
      from pg_proc p where p.oid = v_fn;
    if v_owner is distinct from v_switches_owner then
      raise exception '%: owner is not the owner of ops_switches', v_fn;
    end if;
    if not exists (
      select 1 from pg_proc p
       where p.oid = v_fn
         and p.prokind = 'f'
         and not p.proretset
         and not p.proisstrict
         and not p.proleakproof
         and p.proparallel = 'u'
         and p.proconfig = array['search_path=""']
    ) then
      raise exception '%: unexpected kind, strictness, parallel mark or settings', v_fn;
    end if;
    select count(*) into v_count
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname = (select q.proname from pg_proc q where q.oid = v_fn)
       and p.oid <> v_fn::oid;
    if v_count <> 0 then
      raise exception '%: % other functions of that name exist', v_fn, v_count;
    end if;
  end loop;

  if not exists (
    select 1 from pg_proc p join pg_language l on l.oid = p.prolang
     where p.oid = v_set
       and l.lanname = 'plpgsql'
       and p.provolatile = 'v'
       and not p.prosecdef
       and p.prorettype = 'void'::regtype
       and p.pronargs = 5
       and md5(replace(p.prosrc, E'\r', '')) = '4f57525d80829636e58bad28909cafbb'
  ) then
    raise exception 'public.ops_switch_set: not the function this file writes';
  end if;
  if not exists (
    select 1 from pg_proc p join pg_language l on l.oid = p.prolang
     where p.oid = v_app
       and l.lanname = 'sql'
       and p.provolatile = 's'
       and p.prosecdef
       and p.prorettype = 'boolean'::regtype
       and p.pronargs = 0
       and md5(replace(p.prosrc, E'\r', '')) = 'e74462d39ec6bbd23bcdc1cc58de8139'
  ) then
    raise exception 'public.ops_app_stopped: not the function this file writes';
  end if;

  -- 9. What each function may be executed by, item by item.
  select string_agg(
           format('%s/%s/%s',
                  case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end,
                  a.privilege_type, a.is_grantable::text),
           ', ' order by
             case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end,
             a.privilege_type)
    into v_found
    from pg_proc p,
         lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
   where p.oid = v_set and a.grantee <> p.proowner;
  if v_found is distinct from 'service_role/EXECUTE/false' then
    raise exception 'public.ops_switch_set: unexpected privileges: %', coalesce(v_found, 'none');
  end if;
  select string_agg(
           format('%s/%s/%s',
                  case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end,
                  a.privilege_type, a.is_grantable::text),
           ', ' order by
             case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end,
             a.privilege_type)
    into v_found
    from pg_proc p,
         lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
   where p.oid = v_app and a.grantee <> p.proowner;
  if v_found is distinct from 'anon/EXECUTE/false, authenticated/EXECUTE/false' then
    raise exception 'public.ops_app_stopped: unexpected privileges: %', coalesce(v_found, 'none');
  end if;

  -- 10. The press function refuses what it must, and changes nothing.
  begin
    perform public.ops_switch_set('not_a_switch', true, 'long enough', null, 'sql');
    raise exception 'public.ops_switch_set: a key outside the seven was accepted';
  exception when invalid_parameter_value then
    null;
  end;
  begin
    perform public.ops_switch_set('app', true, '    ab    ', null, 'sql');
    raise exception 'public.ops_switch_set: a reason of 2 characters was accepted';
  exception when invalid_parameter_value then
    null;
  end;
end
$$;

commit;
