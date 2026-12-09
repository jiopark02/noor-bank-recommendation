-- Migration: the catalog of deposit account products
-- Date: 2026-12-09
--
-- Purpose: one row per deposit account product (checking, savings, money
-- market, certificate of deposit), holding the product's catalog record as the
-- finance engine reads it (schemaVersion 'acct-catalog-0'). The deposit
-- account evaluation reads every row and hands the records to the engine,
-- which decides on its own which records it accepts: a record that is not
-- verified, or that breaks the record contract, is reported back as rejected
-- and is not ranked. This file creates the table only; it inserts no record.
--
-- Columns:
--   product_id    the record's productId, kept in a column of its own so it
--                 can be the primary key. A check holds it equal to
--                 record ->> 'productId'.
--   record        the catalog record, a JSON object.
--   product_type  record ->> 'productType', computed by the database.
--   status        record -> provenance -> status, computed by the database.
--   created_at    when the row was inserted.
-- The two computed columns are for reading the table by hand. The database
-- computes them from the record and refuses a write to them, so they cannot
-- disagree with it. The application does not filter on them.
--
-- Why the primary key and the productId check: the engine refuses its whole
-- input when two records share a productId, or when a record's productId is
-- not a string. One such row would fail the evaluation of every user, so the
-- table refuses it instead. Every other fault in a record is the engine's to
-- report, per record.
--
-- Access: service role only, and only to read. RLS is on with no policies;
-- every privilege on the table is revoked from PUBLIC, anon and
-- authenticated, and service_role is granted SELECT and nothing else. There is
-- no write path in the application: records are inserted by hand, by the
-- table's owner. The DO block checks the end state by property and rolls the
-- file back unless every property holds.
--
-- Running it again: every statement is idempotent, rows are kept, and the DO
-- block passes. A table of this name that existed before is kept as it was,
-- so the DO block compares its columns, its computed columns, its primary key
-- and the definition of each check with what this file creates, and refuses
-- any other shape.
--
-- Order: the evaluation route answers a failed read of this table with an
-- error while its switch is on, so this file is applied before the code that
-- reads the table is deployed with the switch on, and removed only after that
-- code is reverted.
--
-- To reverse it (after the application code that reads the table is reverted
-- and deployed; this deletes every record in the table, so copy them first):
--   drop table if exists public.deposit_account_catalog;

begin;

set local lock_timeout = '5s';

create table if not exists public.deposit_account_catalog (
  product_id    text primary key,
  record        jsonb not null,
  product_type  text generated always as (record ->> 'productType') stored,
  status        text generated always as (record #>> '{provenance,status}') stored,
  created_at    timestamptz not null default now(),
  constraint deposit_account_catalog_record_is_object
    check (jsonb_typeof(record) = 'object'),
  constraint deposit_account_catalog_product_id_matches
    check (jsonb_typeof(record -> 'productId') = 'string'
           and record ->> 'productId' = product_id)
);

revoke all on table public.deposit_account_catalog from public, anon, authenticated;
-- A default ACL can hand service_role every table privilege at creation; take
-- them back so it holds only the read.
revoke all on table public.deposit_account_catalog from service_role;
grant select on table public.deposit_account_catalog to service_role;
alter table public.deposit_account_catalog enable row level security;

do $$
declare
  v_table regclass := 'public.deposit_account_catalog'::regclass;
  v_privileges text[] := array[
    'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'
  ];
  v_remaining text;
  v_rls boolean;
  v_policies integer;
  v_triggers integer;
  v_columns text;
  v_generated text;
  v_checks integer;
  v_check_def text;
  -- The definitions as pg_get_expr and pg_get_constraintdef write them.
  v_product_type_expected constant text :=
    '(record ->> ''productType''::text)';
  v_status_expected constant text :=
    '(record #>> ''{provenance,status}''::text[])';
  v_object_check_expected constant text :=
    'CHECK ((jsonb_typeof(record) = ''object''::text))';
  v_match_check_expected constant text :=
    'CHECK (((jsonb_typeof((record -> ''productId''::text)) = ''string''::text) AND ((record ->> ''productId''::text) = product_id)))';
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
      'public.deposit_account_catalog: client roles still hold privileges after revoke: %',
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
    raise exception 'public.deposit_account_catalog: PUBLIC still holds a table privilege';
  end if;

  -- 3. RLS on, no policies, no triggers.
  select c.relrowsecurity into v_rls from pg_class c where c.oid = v_table;
  if v_rls is distinct from true then
    raise exception 'public.deposit_account_catalog: row level security is not enabled';
  end if;
  select count(*) into v_policies from pg_policy where polrelid = v_table;
  if v_policies <> 0 then
    raise exception 'public.deposit_account_catalog: expected no policies, found %', v_policies;
  end if;
  select count(*) into v_triggers
    from pg_trigger t
   where t.tgrelid = v_table
     and not t.tgisinternal;
  if v_triggers <> 0 then
    raise exception 'public.deposit_account_catalog: expected no triggers, found %', v_triggers;
  end if;

  -- 4. service_role reads, and holds nothing else.
  if not has_table_privilege('service_role', v_table, 'SELECT') then
    raise exception 'public.deposit_account_catalog: service_role lacks SELECT';
  end if;
  select string_agg(p.privilege, ', ')
    into v_remaining
    from unnest(v_privileges) as p(privilege)
   where p.privilege <> 'SELECT'
     and has_table_privilege('service_role', v_table, p.privilege);
  if v_remaining is not null then
    raise exception
      'public.deposit_account_catalog: service_role holds privileges beyond SELECT: %',
      v_remaining;
  end if;

  -- 5. The columns, by name, type and nullability, in order.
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
     'product_id text not null, record jsonb not null, product_type text, status text, created_at timestamp with time zone not null' then
    raise exception
      'public.deposit_account_catalog: unexpected columns, found: %', coalesce(v_columns, 'none');
  end if;

  -- 6. The two computed columns are stored generated columns with the
  --    expected expressions; no other column is generated.
  select string_agg(
           format('%s=%s', a.attname, pg_get_expr(d.adbin, d.adrelid)),
           '; ' order by a.attnum)
    into v_generated
    from pg_attribute a
    join pg_attrdef d
      on d.adrelid = a.attrelid
     and d.adnum = a.attnum
   where a.attrelid = v_table
     and a.attgenerated = 's';
  if v_generated is distinct from
     format('product_type=%s; status=%s', v_product_type_expected, v_status_expected) then
    raise exception
      'public.deposit_account_catalog: unexpected generated columns, found: %',
      coalesce(v_generated, 'none');
  end if;

  -- 7. Exactly two checks, each compared by its definition and not by its
  --    name: a check of the same name with another condition, or one not yet
  --    validated, fails here.
  select count(*) into v_checks
    from pg_constraint k
   where k.conrelid = v_table
     and k.contype = 'c';
  if v_checks <> 2 then
    raise exception
      'public.deposit_account_catalog: expected two check constraints, found %', v_checks;
  end if;
  select pg_get_constraintdef(k.oid) into v_check_def
    from pg_constraint k
   where k.conrelid = v_table
     and k.contype = 'c'
     and k.conname = 'deposit_account_catalog_record_is_object'
     and k.convalidated;
  if v_check_def is distinct from v_object_check_expected then
    raise exception
      'public.deposit_account_catalog: the record check is not the expected one, found: %',
      coalesce(v_check_def, 'none');
  end if;
  select pg_get_constraintdef(k.oid) into v_check_def
    from pg_constraint k
   where k.conrelid = v_table
     and k.contype = 'c'
     and k.conname = 'deposit_account_catalog_product_id_matches'
     and k.convalidated;
  if v_check_def is distinct from v_match_check_expected then
    raise exception
      'public.deposit_account_catalog: the productId check is not the expected one, found: %',
      coalesce(v_check_def, 'none');
  end if;

  -- 8. product_id alone is the primary key.
  if not exists (
    select 1
      from pg_index i
      join pg_attribute a
        on a.attrelid = i.indrelid
       and a.attnum = i.indkey[0]
     where i.indrelid = v_table
       and i.indisprimary
       and i.indnkeyatts = 1
       and a.attname = 'product_id'
  ) then
    raise exception 'public.deposit_account_catalog: product_id is not the primary key';
  end if;
end
$$;

commit;
