-- Migration: the day a user first used the service, two kinds of values users
-- enter themselves, and the days a user was asked about a tax deadline
-- Date: 2026-12-31
--
-- Purpose: four tables, one row or a short list per user.
--
--   user_first_use         when the user first used the service. For a user
--                          who comes after the table is created: when they
--                          first connected a bank, written by a trigger on
--                          plaid_connections. For a user who exists by then:
--                          the earlier of their sign-up (users.created_at)
--                          and the earliest connection they still have, or
--                          the sign-up when they never connected a bank,
--                          written by this file. The calendar date in the
--                          user's own time zone is filled in later, once, by
--                          the application, because the database does not
--                          know the time zone.
--   user_tax_answers       the user's answers about one tax deadline, one row
--                          per user, deadline and kind. Kind tax_due: an
--                          amount, nothing to pay, a refund, already paid, or
--                          not sure. Kind tax_complete: an amount, or
--                          complete. A row means the user answered, "not
--                          sure" included. confirmed_at is when the user
--                          confirmed the answer as it stands; it is null until
--                          then, and again once the answer changes.
--   user_tax_question_days the days the user was asked about one tax
--                          deadline, one row per user, deadline, kind of
--                          question and day. The kinds are tax_due and
--                          tax_complete, the questions those answers belong
--                          to, and confirm, whether a stored answer still
--                          holds; each is counted on its own, so all three
--                          can be on record for one day. Kept apart from the
--                          answers, so that a user who was asked and did not
--                          answer is on record too. The day is the user's own
--                          calendar date, decided by the server. Rows are
--                          added, never changed.
--   user_planned_expenses  large expenses the user expects: a label, an
--                          amount, a date and whether it is the April tax.
--                          Rows are added, changed in those four columns, and
--                          deleted; created_at stays the moment of adding.
--
-- Functions, each called by the server only:
--   user_first_use_fix_date      writes the date where it is still empty.
--                                'fixed', 'already_fixed' (nothing written),
--                                or 'missing' (the user has no row).
--   user_tax_answer_save         stores the answer, replacing an earlier one
--                                of the same deadline and kind. 'saved' (the
--                                moment is new and any confirmation is gone),
--                                or 'unchanged' when the choice and the amount
--                                are the stored ones: nothing is written, so a
--                                repeated request does not undo a
--                                confirmation. "Not sure" is the exception: it
--                                is 'saved' again each time.
--   user_tax_answer_confirm      records that the user confirmed the answer
--                                passed in. 'confirmed'; 'already_confirmed'
--                                (the earlier moment is kept); 'changed' (the
--                                stored choice or amount is another one);
--                                'missing' (no such answer). Only 'confirmed'
--                                writes.
--   user_tax_question_day_add    'added', or 'already_added' when that user,
--                                deadline, kind and day are on record; then
--                                nothing is written.
--   user_planned_expense_add     'added'; 'already_added' (the same id with
--                                the same values, so a repeated request leaves
--                                one row); 'id_conflict' (the same id with
--                                other values, also when the row was changed
--                                after it was added); 'limit_reached' (the
--                                user already has 50 rows). Only 'added'
--                                writes.
--   user_planned_expense_update  writes the label, the amount, the date and the
--                                April tax mark. 'updated' or 'not_found'. The
--                                id of another user's row is 'not_found' too.
--   user_planned_expense_delete  'deleted' or 'not_found'. The id of another
--                                user's row is 'not_found' too.
-- A null argument is refused with SQLSTATE 22023, except the amount of a tax
-- answer, which is null unless the choice is 'amount'. A value the table's
-- checks do not admit is refused with 23514.
--
-- Amounts are integer cents, from 1 to 1000000000.
--
-- A failure to record the first use never fails the bank connection. The
-- trigger's work runs inside an exception block: an error there is undone on
-- its own, a warning with the SQLSTATE and nothing about the user goes to the
-- database log (where log_min_messages is warning or lower), and the
-- connection row is stored. The function waits for a
-- lock for at most one second, so a blocked table ends in that warning rather
-- than in the caller's timeout. Two things are not caught, because PostgreSQL
-- does not hand them to such a block: a cancelled statement and a lost server.
--
-- How a missing row is found. While the user still has a connection, this
-- lists them:
--   select distinct c.user_id
--     from public.plaid_connections c
--    where not exists (select 1 from public.user_first_use f
--                       where f.user_id = c.user_id);
-- user_first_use_fix_date also answers 'missing' for such a user. Once the
-- user has deleted every connection, only the warning in the log is left.
--
-- How a missing row is filled in. The user's next new connection does it: the
-- trigger stores the earliest created_at of the connections the user has at
-- that moment, not only the new one's. The insert below does it for everyone
-- at once, and changes no row that exists. Unlike the trigger, it stores the
-- sign-up (users.created_at) when that is earlier than the connections, also
-- for a user who came after the table was created:
--   insert into public.user_first_use (user_id, first_used_at)
--   select u.id, least(u.created_at, min(c.created_at))
--     from public.users u
--     join public.plaid_connections c on c.user_id = u.id
--    group by u.id, u.created_at
--   on conflict (user_id) do nothing;
--
-- Users who exist when the table is created get a row in this file: the
-- earlier of users.created_at and the earliest created_at of the connections
-- they still have. Connections without a created_at are left out of that
-- comparison, and a user with none left gets users.created_at. An earlier
-- connection the user has since deleted cannot be seen. For a connection
-- stored later without a created_at, the trigger uses the current time.
--
-- Access: service role only. RLS is on with no policies. Every privilege on
-- the tables and EXECUTE on the functions is revoked from PUBLIC, anon and
-- authenticated. service_role is granted what the functions and the
-- application's reads use: SELECT and INSERT on all four tables, UPDATE on
-- user_first_use.first_used_date only, UPDATE on user_tax_answers, UPDATE on
-- label, amount_cents, expense_date and is_april_tax of user_planned_expenses
-- only, DELETE on user_planned_expenses, and EXECUTE on the seven functions
-- above. No role is granted EXECUTE on the trigger function; firing a trigger
-- does not need it.
-- All functions are SECURITY INVOKER with an empty search_path.
--
-- Deletion: user_id cascades from public.users. Disconnecting a bank deletes
-- nothing here, so connecting again keeps the first moment.
--
-- Locks, held from the start to the commit: first public.users in SHARE ROW
-- EXCLUSIVE mode, the mode the new foreign keys need, then plaid_connections
-- in ACCESS EXCLUSIVE mode. While the file runs, writes to users wait, and so
-- do reads and writes of plaid_connections, so no connection can be stored
-- between the fill for existing users and the trigger. The order matters:
-- deleting a user locks users and then looks at plaid_connections, and the
-- opposite order here could deadlock with it. lock_timeout bounds every wait
-- of this file.
--
-- Running it again changes no stored value. The tables are kept, the fill for
-- existing users runs only in the run that creates user_first_use, and it and
-- the trigger insert with "on conflict do nothing". The privileges, the
-- functions and the trigger are set again. A table of one of these names that
-- existed before is kept as it was, so the closing DO block compares columns,
-- defaults and constraints with what this file creates and refuses any other
-- shape; nothing here converts one.
--
-- Order: apply this file to a database before deploying code that reads the
-- tables or calls the functions against it. Whether it is applied is live
-- state.
--
-- To reverse it, after the application code that uses these objects is
-- reverted and deployed. This deletes every tax answer, every day a user was
-- asked, and every planned expense.
-- It keeps user_first_use on purpose: its moments cannot be worked out again
-- once a connection is gone.
--   begin;
--   set local lock_timeout = '5s';
--   drop trigger if exists trg_plaid_connections_first_use on public.plaid_connections;
--   drop function if exists public.user_first_use_on_connection();
--   drop function if exists public.user_first_use_fix_date(uuid, date);
--   drop function if exists public.user_tax_answer_save(uuid, date, text, text, bigint);
--   drop function if exists public.user_tax_answer_confirm(uuid, date, text, text, bigint);
--   drop function if exists public.user_tax_question_day_add(uuid, date, text, date);
--   drop function if exists public.user_planned_expense_add(uuid, uuid, text, bigint, date, boolean);
--   drop function if exists public.user_planned_expense_update(uuid, uuid, text, bigint, date, boolean);
--   drop function if exists public.user_planned_expense_delete(uuid, uuid);
--   drop table if exists public.user_planned_expenses;
--   drop table if exists public.user_tax_question_days;
--   drop table if exists public.user_tax_answers;
--   commit;
-- Applying this file again after that finds user_first_use and does not fill
-- it, so users who connected a bank in between have no row: run the insert
-- under "How a missing row is filled in" afterwards.
-- To give up the first-use moments too, which cannot be undone:
--   drop table if exists public.user_first_use;

begin;

set local lock_timeout = '5s';
set local search_path = '';

lock table public.users in share row exclusive mode;
lock table public.plaid_connections in access exclusive mode;

-- Stop with a clear message where the schema is not the one this file needs,
-- and note, for this transaction, whether user_first_use is about to be
-- created. The locks above make two runs of this file take turns.
do $$
declare
  v_found text;
begin
  select string_agg(
           format('%s.%s %s%s', c.relname, a.attname,
                  format_type(a.atttypid, a.atttypmod),
                  case when a.attnotnull then ' not null' else '' end),
           ', ' order by c.relname collate "C", a.attname collate "C")
    into v_found
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
   where not a.attisdropped
     and ((a.attrelid = 'public.users'::regclass and a.attname in ('id', 'created_at'))
       or (a.attrelid = 'public.plaid_connections'::regclass and a.attname = 'user_id'));
  if v_found is distinct from
     'plaid_connections.user_id uuid not null, users.created_at timestamp with time zone not null, users.id uuid not null' then
    raise exception 'this file needs other column types or constraints, found: %', v_found;
  end if;

  if not exists (
    select 1
      from pg_attribute a
     where a.attrelid = 'public.plaid_connections'::regclass
       and a.attname = 'created_at'
       and not a.attisdropped
       and a.atttypid = 'timestamptz'::regtype
  ) then
    raise exception 'public.plaid_connections.created_at is missing or not timestamptz';
  end if;

  perform set_config(
    'user_first_use.table_is_new',
    case when to_regclass('public.user_first_use') is null then 'yes' else 'no' end,
    true);
end
$$;

create table if not exists public.user_first_use (
  user_id          uuid primary key references public.users(id) on delete cascade,
  first_used_at    timestamptz not null,
  first_used_date  date,
  -- A calendar date anywhere on earth is within one day of the UTC date.
  constraint user_first_use_date_near_moment
    check (abs(first_used_date - (first_used_at at time zone 'UTC')::date) <= 1)
);

create table if not exists public.user_tax_answers (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.users(id) on delete cascade,
  due_date      date not null,
  kind          text not null default 'tax_due',
  choice        text not null,
  amount_cents  bigint,
  answered_at   timestamptz not null default now(),
  confirmed_at  timestamptz,
  constraint user_tax_answers_amount_rule
    check (
      (choice = 'amount' and amount_cents is not null
        and amount_cents >= 1 and amount_cents <= 1000000000)
      or (choice <> 'amount' and amount_cents is null)
    ),
  constraint user_tax_answers_choice_known
    check (
      (kind = 'tax_due' and choice in ('amount', 'none', 'refund', 'paid', 'unsure'))
      or (kind = 'tax_complete' and choice in ('amount', 'complete'))
    ),
  constraint user_tax_answers_confirmed_not_before_answer
    check (confirmed_at >= answered_at),
  constraint user_tax_answers_kind_known
    check (kind in ('tax_due', 'tax_complete')),
  constraint user_tax_answers_user_due_kind_key unique (user_id, due_date, kind)
);

create table if not exists public.user_tax_question_days (
  user_id   uuid not null references public.users(id) on delete cascade,
  due_date  date not null,
  kind      text not null,
  asked_on  date not null,
  constraint user_tax_question_days_kind_known
    check (kind in ('tax_due', 'tax_complete', 'confirm')),
  constraint user_tax_question_days_pkey
    primary key (user_id, due_date, kind, asked_on)
);

create table if not exists public.user_planned_expenses (
  user_id       uuid not null references public.users(id) on delete cascade,
  id            uuid not null,
  label         text not null,
  amount_cents  bigint not null,
  expense_date  date not null,
  is_april_tax  boolean not null default false,
  created_at    timestamptz not null default now(),
  constraint user_planned_expenses_pkey primary key (user_id, id),
  constraint user_planned_expenses_amount_range
    check (amount_cents >= 1 and amount_cents <= 1000000000),
  constraint user_planned_expenses_label_text
    check (char_length(label) >= 1 and char_length(label) <= 80
      and label !~ '[\u0001-\u001F\u007F-\u009F]')
);

-- service_role is in each revoke because a default ACL can hand it every
-- table privilege at creation; the grants below are then all it holds.
revoke all on table public.user_first_use from public, anon, authenticated, service_role;
revoke all on table public.user_tax_answers from public, anon, authenticated, service_role;
revoke all on table public.user_tax_question_days from public, anon, authenticated, service_role;
revoke all on table public.user_planned_expenses from public, anon, authenticated, service_role;

grant select, insert on table public.user_first_use to service_role;
grant update (first_used_date) on table public.user_first_use to service_role;
grant select, insert, update on table public.user_tax_answers to service_role;
grant select, insert on table public.user_tax_question_days to service_role;
grant select, insert, delete on table public.user_planned_expenses to service_role;
grant update (label, amount_cents, expense_date, is_april_tax)
  on table public.user_planned_expenses to service_role;

alter table public.user_first_use enable row level security;
alter table public.user_tax_answers enable row level security;
alter table public.user_tax_question_days enable row level security;
alter table public.user_planned_expenses enable row level security;

create or replace function public.user_first_use_on_connection()
returns trigger
language plpgsql
volatile
security invoker
set search_path = ''
set lock_timeout = '1s'
as $$
begin
  -- The connection must be stored whatever happens in here.
  begin
    -- The new row is among the rows read. min() passes over a created_at that
    -- is null; when nothing else is left, the moment is now.
    insert into public.user_first_use (user_id, first_used_at)
    select new.user_id, coalesce(pg_catalog.min(c.created_at), pg_catalog.now())
      from public.plaid_connections c
     where c.user_id = new.user_id
    on conflict (user_id) do nothing;
  exception when others then
    raise warning 'user_first_use: the first use of a user was not recorded, SQLSTATE %', sqlstate;
  end;
  return null;
end
$$;

revoke all on function public.user_first_use_on_connection()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_plaid_connections_first_use on public.plaid_connections;
create trigger trg_plaid_connections_first_use
after insert on public.plaid_connections
for each row execute function public.user_first_use_on_connection();

-- Existing users, only in the run that created the table. least() and min()
-- pass over nulls, and users.created_at is never null.
do $$
begin
  if current_setting('user_first_use.table_is_new') = 'yes' then
    insert into public.user_first_use (user_id, first_used_at)
    select u.id,
           least(u.created_at,
                 (select min(c.created_at)
                    from public.plaid_connections c
                   where c.user_id = u.id))
      from public.users u
    on conflict (user_id) do nothing;
  end if;
end
$$;

create or replace function public.user_first_use_fix_date(
  p_user_id uuid,
  p_date date
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  if p_user_id is null or p_date is null then
    raise exception 'user_first_use_fix_date: invalid arguments'
      using errcode = '22023';
  end if;

  -- Of two calls at once, the second waits for the first and then finds the
  -- date no longer null.
  update public.user_first_use f
     set first_used_date = p_date
   where f.user_id = p_user_id
     and f.first_used_date is null;
  if found then
    return 'fixed';
  end if;

  if exists (
    select 1 from public.user_first_use f where f.user_id = p_user_id
  ) then
    return 'already_fixed';
  end if;
  return 'missing';
end
$$;

revoke all on function public.user_first_use_fix_date(uuid, date)
  from public, anon, authenticated;
grant execute on function public.user_first_use_fix_date(uuid, date)
  to service_role;

create or replace function public.user_tax_answer_save(
  p_user_id uuid,
  p_due_date date,
  p_kind text,
  p_choice text,
  p_amount_cents bigint
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  if p_user_id is null or p_due_date is null or p_kind is null
     or p_choice is null then
    raise exception 'user_tax_answer_save: invalid arguments'
      using errcode = '22023';
  end if;

  -- One statement: the answer, its amount and its moments change together, or
  -- none of them does.
  insert into public.user_tax_answers as t
    (user_id, due_date, kind, choice, amount_cents, answered_at)
  values
    (p_user_id, p_due_date, p_kind, p_choice, p_amount_cents, pg_catalog.now())
  on conflict (user_id, due_date, kind) do update
     set choice = excluded.choice,
         amount_cents = excluded.amount_cents,
         answered_at = excluded.answered_at,
         confirmed_at = null
   where t.choice <> excluded.choice
      or t.amount_cents is distinct from excluded.amount_cents
      or excluded.choice = 'unsure';
  if found then
    return 'saved';
  end if;
  return 'unchanged';
end
$$;

revoke all on function public.user_tax_answer_save(uuid, date, text, text, bigint)
  from public, anon, authenticated;
grant execute on function public.user_tax_answer_save(uuid, date, text, text, bigint)
  to service_role;

create or replace function public.user_tax_answer_confirm(
  p_user_id uuid,
  p_due_date date,
  p_kind text,
  p_choice text,
  p_amount_cents bigint
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_same boolean;
  v_confirmed_at timestamptz;
begin
  if p_user_id is null or p_due_date is null or p_kind is null
     or p_choice is null then
    raise exception 'user_tax_answer_confirm: invalid arguments'
      using errcode = '22023';
  end if;

  -- The row stays locked to the end, so the answer compared here is the one
  -- confirmed below.
  select t.choice = p_choice and t.amount_cents is not distinct from p_amount_cents,
         t.confirmed_at
    into v_same, v_confirmed_at
    from public.user_tax_answers t
   where t.user_id = p_user_id
     and t.due_date = p_due_date
     and t.kind = p_kind
     for update;
  if not found then
    return 'missing';
  end if;
  if not v_same then
    return 'changed';
  end if;
  if v_confirmed_at is not null then
    return 'already_confirmed';
  end if;

  -- now() is the start of this call's transaction, which can be earlier than
  -- the answer when an answer saved meanwhile was waited for above.
  update public.user_tax_answers t
     set confirmed_at = greatest(pg_catalog.now(), t.answered_at)
   where t.user_id = p_user_id
     and t.due_date = p_due_date
     and t.kind = p_kind;
  return 'confirmed';
end
$$;

revoke all on function public.user_tax_answer_confirm(uuid, date, text, text, bigint)
  from public, anon, authenticated;
grant execute on function public.user_tax_answer_confirm(uuid, date, text, text, bigint)
  to service_role;

create or replace function public.user_tax_question_day_add(
  p_user_id uuid,
  p_due_date date,
  p_kind text,
  p_asked_on date
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  if p_user_id is null or p_due_date is null or p_kind is null
     or p_asked_on is null then
    raise exception 'user_tax_question_day_add: invalid arguments'
      using errcode = '22023';
  end if;

  insert into public.user_tax_question_days (user_id, due_date, kind, asked_on)
  values (p_user_id, p_due_date, p_kind, p_asked_on)
  on conflict (user_id, due_date, kind, asked_on) do nothing;
  if found then
    return 'added';
  end if;
  return 'already_added';
end
$$;

revoke all on function public.user_tax_question_day_add(uuid, date, text, date)
  from public, anon, authenticated;
grant execute on function public.user_tax_question_day_add(uuid, date, text, date)
  to service_role;

create or replace function public.user_planned_expense_add(
  p_user_id uuid,
  p_id uuid,
  p_label text,
  p_amount_cents bigint,
  p_expense_date date,
  p_is_april_tax boolean
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  v_max_rows constant integer := 50;
  v_same boolean;
  v_count bigint;
begin
  if p_user_id is null or p_id is null or p_label is null
     or p_amount_cents is null or p_expense_date is null
     or p_is_april_tax is null then
    raise exception 'user_planned_expense_add: invalid arguments'
      using errcode = '22023';
  end if;

  -- Calls for the same user take turns here, so the reads below see every row
  -- an earlier call committed.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('user_planned_expenses:' || p_user_id::text, 0));

  -- Before the count: a repeated request is answered as such at the limit too.
  select e.label = p_label
         and e.amount_cents = p_amount_cents
         and e.expense_date = p_expense_date
         and e.is_april_tax = p_is_april_tax
    into v_same
    from public.user_planned_expenses e
   where e.user_id = p_user_id
     and e.id = p_id;
  if found then
    return case when v_same then 'already_added' else 'id_conflict' end;
  end if;

  select pg_catalog.count(*)
    into v_count
    from public.user_planned_expenses e
   where e.user_id = p_user_id;
  if v_count >= v_max_rows then
    return 'limit_reached';
  end if;

  insert into public.user_planned_expenses
    (user_id, id, label, amount_cents, expense_date, is_april_tax)
  values
    (p_user_id, p_id, p_label, p_amount_cents, p_expense_date, p_is_april_tax);

  return 'added';
end
$$;

revoke all on function public.user_planned_expense_add(uuid, uuid, text, bigint, date, boolean)
  from public, anon, authenticated;
grant execute on function public.user_planned_expense_add(uuid, uuid, text, bigint, date, boolean)
  to service_role;

create or replace function public.user_planned_expense_update(
  p_user_id uuid,
  p_id uuid,
  p_label text,
  p_amount_cents bigint,
  p_expense_date date,
  p_is_april_tax boolean
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  if p_user_id is null or p_id is null or p_label is null
     or p_amount_cents is null or p_expense_date is null
     or p_is_april_tax is null then
    raise exception 'user_planned_expense_update: invalid arguments'
      using errcode = '22023';
  end if;

  update public.user_planned_expenses e
     set label = p_label,
         amount_cents = p_amount_cents,
         expense_date = p_expense_date,
         is_april_tax = p_is_april_tax
   where e.user_id = p_user_id
     and e.id = p_id;
  if found then
    return 'updated';
  end if;
  return 'not_found';
end
$$;

revoke all on function public.user_planned_expense_update(uuid, uuid, text, bigint, date, boolean)
  from public, anon, authenticated;
grant execute on function public.user_planned_expense_update(uuid, uuid, text, bigint, date, boolean)
  to service_role;

create or replace function public.user_planned_expense_delete(
  p_user_id uuid,
  p_id uuid
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  if p_user_id is null or p_id is null then
    raise exception 'user_planned_expense_delete: invalid arguments'
      using errcode = '22023';
  end if;

  delete from public.user_planned_expenses e
   where e.user_id = p_user_id
     and e.id = p_id;
  if found then
    return 'deleted';
  end if;
  return 'not_found';
end
$$;

revoke all on function public.user_planned_expense_delete(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.user_planned_expense_delete(uuid, uuid)
  to service_role;

-- The end state, by property. Any difference rolls the whole file back.
do $$
declare
  v_privileges text[] := array[
    'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'
  ];
  v_plaid regclass := 'public.plaid_connections'::regclass;
  v_t record;
  v_f record;
  v_table regclass;
  v_fn regprocedure;
  v_found text;
  v_list text[];
  v_count integer;
begin
  -- MAINTAIN exists from PostgreSQL 17; has_table_privilege rejects it before.
  if current_setting('server_version_num')::integer >= 170000 then
    v_privileges := v_privileges || 'MAINTAIN'::text;
  end if;

  for v_t in
    select *
      from (values
        (
          'public.user_first_use',
          array['SELECT', 'INSERT'],
          array['first_used_date'],
          'user_id uuid not null, first_used_at timestamp with time zone not null, first_used_date date',
          array[
            'user_first_use_date_near_moment CHECK ((abs((first_used_date - ((first_used_at AT TIME ZONE ''UTC''::text))::date)) <= 1))',
            'user_first_use_pkey PRIMARY KEY (user_id)',
            'user_first_use_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE'
          ]
        ),
        (
          'public.user_tax_answers',
          array['SELECT', 'INSERT', 'UPDATE'],
          array['id', 'user_id', 'due_date', 'kind', 'choice', 'amount_cents', 'answered_at', 'confirmed_at'],
          'id uuid not null default gen_random_uuid(), user_id uuid not null, due_date date not null, kind text not null default ''tax_due''::text, choice text not null, amount_cents bigint, answered_at timestamp with time zone not null default now(), confirmed_at timestamp with time zone',
          array[
            'user_tax_answers_amount_rule CHECK ((((choice = ''amount''::text) AND (amount_cents IS NOT NULL) AND (amount_cents >= 1) AND (amount_cents <= 1000000000)) OR ((choice <> ''amount''::text) AND (amount_cents IS NULL))))',
            'user_tax_answers_choice_known CHECK ((((kind = ''tax_due''::text) AND (choice = ANY (ARRAY[''amount''::text, ''none''::text, ''refund''::text, ''paid''::text, ''unsure''::text]))) OR ((kind = ''tax_complete''::text) AND (choice = ANY (ARRAY[''amount''::text, ''complete''::text])))))',
            'user_tax_answers_confirmed_not_before_answer CHECK ((confirmed_at >= answered_at))',
            'user_tax_answers_kind_known CHECK ((kind = ANY (ARRAY[''tax_due''::text, ''tax_complete''::text])))',
            'user_tax_answers_pkey PRIMARY KEY (id)',
            'user_tax_answers_user_due_kind_key UNIQUE (user_id, due_date, kind)',
            'user_tax_answers_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE'
          ]
        ),
        (
          'public.user_tax_question_days',
          array['SELECT', 'INSERT'],
          array[]::text[],
          'user_id uuid not null, due_date date not null, kind text not null, asked_on date not null',
          array[
            'user_tax_question_days_kind_known CHECK ((kind = ANY (ARRAY[''tax_due''::text, ''tax_complete''::text, ''confirm''::text])))',
            'user_tax_question_days_pkey PRIMARY KEY (user_id, due_date, kind, asked_on)',
            'user_tax_question_days_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE'
          ]
        ),
        (
          'public.user_planned_expenses',
          array['SELECT', 'INSERT', 'DELETE'],
          array['label', 'amount_cents', 'expense_date', 'is_april_tax'],
          'user_id uuid not null, id uuid not null, label text not null, amount_cents bigint not null, expense_date date not null, is_april_tax boolean not null default false, created_at timestamp with time zone not null default now()',
          array[
            'user_planned_expenses_amount_range CHECK (((amount_cents >= 1) AND (amount_cents <= 1000000000)))',
            'user_planned_expenses_label_text CHECK (((char_length(label) >= 1) AND (char_length(label) <= 80) AND (label !~ ''[\u0001-\u001F\u007F-\u009F]''::text)))',
            'user_planned_expenses_pkey PRIMARY KEY (user_id, id)',
            'user_planned_expenses_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE'
          ]
        )
      ) as t(table_name, service_privileges, service_update_columns, columns, constraints)
  loop
    v_table := v_t.table_name::regclass;

    -- 1. No privilege for anon or authenticated, at table or column level.
    select string_agg(format('%s %s', r.role_name, p.privilege), ', ')
      into v_found
      from unnest(array['anon', 'authenticated']) as r(role_name)
     cross join unnest(v_privileges) as p(privilege)
     where has_table_privilege(r.role_name, v_table, p.privilege)
        or has_any_column_privilege(r.role_name, v_table, 'SELECT,INSERT,UPDATE,REFERENCES');
    if v_found is not null then
      raise exception '%: client roles still hold privileges: %', v_table, v_found;
    end if;

    -- 2. No table privilege for PUBLIC (grantee 0).
    if exists (
      select 1
        from pg_class c,
             lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
       where c.oid = v_table
         and a.grantee = 0
    ) then
      raise exception '%: PUBLIC still holds a table privilege', v_table;
    end if;

    -- 3. service_role holds exactly the listed privileges, and UPDATE on
    --    exactly the listed columns.
    select string_agg(p.privilege, ', ')
      into v_found
      from unnest(v_privileges) as p(privilege)
     where (p.privilege = any(v_t.service_privileges))
           <> has_table_privilege('service_role', v_table, p.privilege);
    if v_found is not null then
      raise exception '%: service_role privileges differ from the granted ones at: %',
        v_table, v_found;
    end if;
    select string_agg(a.attname::text, ', ')
      into v_found
      from pg_attribute a
     where a.attrelid = v_table
       and a.attnum > 0
       and not a.attisdropped
       and (a.attname::text = any(v_t.service_update_columns))
           <> has_column_privilege('service_role', v_table, a.attnum, 'UPDATE');
    if v_found is not null then
      raise exception '%: service_role column UPDATE differs from the granted one at: %',
        v_table, v_found;
    end if;

    -- 4. RLS on, no policies, no triggers; the owner keeps DELETE, so the
    --    cascade from public.users can run.
    if not (select c.relrowsecurity from pg_class c where c.oid = v_table) then
      raise exception '%: row level security is not enabled', v_table;
    end if;
    if exists (select 1 from pg_policy where polrelid = v_table) then
      raise exception '%: expected no policies', v_table;
    end if;
    if exists (
      select 1 from pg_trigger t where t.tgrelid = v_table and not t.tgisinternal
    ) then
      raise exception '%: expected no triggers', v_table;
    end if;
    if not exists (
      select 1 from pg_class c
       where c.oid = v_table
         and has_table_privilege(c.relowner, v_table, 'DELETE')
    ) then
      raise exception '%: the table owner lacks DELETE', v_table;
    end if;

    -- 5. The columns with type, nullability and default, in order.
    select string_agg(
             format('%s %s%s%s', a.attname, format_type(a.atttypid, a.atttypmod),
                    case when a.attnotnull then ' not null' else '' end,
                    coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), '')),
             ', ' order by a.attnum)
      into v_found
      from pg_attribute a
      left join pg_attrdef d
        on d.adrelid = a.attrelid
       and d.adnum = a.attnum
     where a.attrelid = v_table
       and a.attnum > 0
       and not a.attisdropped;
    if v_found is distinct from v_t.columns then
      raise exception '%: unexpected columns, found: %', v_table, v_found;
    end if;

    -- 6. The constraints by name and definition, and no others of these kinds.
    select array_agg(
             format('%s %s', k.conname, pg_get_constraintdef(k.oid))
             order by k.conname collate "C")
      into v_list
      from pg_constraint k
     where k.conrelid = v_table
       and k.contype in ('p', 'u', 'f', 'c', 'x');
    if v_list is distinct from v_t.constraints then
      raise exception '%: unexpected constraints, found: %', v_table, v_list;
    end if;
  end loop;

  -- 7. Each function: one of its name, SECURITY INVOKER, exactly the listed
  --    settings, and EXECUTE for exactly the listed holders. A null ACL is
  --    the default, which grants EXECUTE to PUBLIC.
  for v_f in
    select *
      from (values
        ('public.user_first_use_on_connection()',
         array['lock_timeout=1s', 'search_path=""'],
         array['OWNER EXECUTE']),
        ('public.user_first_use_fix_date(uuid, date)',
         array['search_path=""'],
         array['OWNER EXECUTE', 'service_role EXECUTE']),
        ('public.user_tax_answer_save(uuid, date, text, text, bigint)',
         array['search_path=""'],
         array['OWNER EXECUTE', 'service_role EXECUTE']),
        ('public.user_tax_answer_confirm(uuid, date, text, text, bigint)',
         array['search_path=""'],
         array['OWNER EXECUTE', 'service_role EXECUTE']),
        ('public.user_tax_question_day_add(uuid, date, text, date)',
         array['search_path=""'],
         array['OWNER EXECUTE', 'service_role EXECUTE']),
        ('public.user_planned_expense_add(uuid, uuid, text, bigint, date, boolean)',
         array['lock_timeout=2s', 'search_path=""'],
         array['OWNER EXECUTE', 'service_role EXECUTE']),
        ('public.user_planned_expense_update(uuid, uuid, text, bigint, date, boolean)',
         array['search_path=""'],
         array['OWNER EXECUTE', 'service_role EXECUTE']),
        ('public.user_planned_expense_delete(uuid, uuid)',
         array['search_path=""'],
         array['OWNER EXECUTE', 'service_role EXECUTE'])
      ) as f(signature, settings, holders)
  loop
    v_fn := v_f.signature::regprocedure;

    select count(*)
      into v_count
      from pg_proc p
      join pg_proc q
        on q.pronamespace = p.pronamespace
       and q.proname = p.proname
     where p.oid = v_fn;
    if v_count <> 1 then
      raise exception '%: expected one function of this name, found %', v_fn, v_count;
    end if;

    if (select p.prosecdef from pg_proc p where p.oid = v_fn) then
      raise exception '%: expected SECURITY INVOKER', v_fn;
    end if;

    select array_agg(s.setting order by s.setting collate "C")
      into v_list
      from pg_proc p,
           lateral unnest(p.proconfig) as s(setting)
     where p.oid = v_fn;
    if v_list is distinct from v_f.settings then
      raise exception '%: unexpected settings: %', v_fn, v_list;
    end if;

    select array_agg(e.entry order by e.entry collate "C")
      into v_list
      from (
        select format('%s %s',
                 case
                   when a.grantee = 0 then 'PUBLIC'
                   when a.grantee = p.proowner then 'OWNER'
                   else pg_get_userbyid(a.grantee)::text
                 end,
                 a.privilege_type) as entry
          from pg_proc p,
               lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
         where p.oid = v_fn
      ) e;
    if v_list is distinct from v_f.holders then
      raise exception '%: unexpected holders of EXECUTE: %', v_fn, v_list;
    end if;

    -- Through role membership too, which the ACL alone does not show.
    if has_function_privilege('anon', v_fn, 'EXECUTE')
       or has_function_privilege('authenticated', v_fn, 'EXECUTE') then
      raise exception '%: anon or authenticated holds EXECUTE', v_fn;
    end if;
  end loop;

  -- 8. The trigger on plaid_connections, enabled, by definition; and
  --    service_role can read the rows the trigger function reads.
  if not exists (
    select 1
      from pg_trigger t
     where t.tgrelid = v_plaid
       and not t.tgisinternal
       and t.tgenabled = 'O'
       and pg_get_triggerdef(t.oid) =
           'CREATE TRIGGER trg_plaid_connections_first_use AFTER INSERT ON public.plaid_connections FOR EACH ROW EXECUTE FUNCTION public.user_first_use_on_connection()'
  ) then
    raise exception 'public.plaid_connections: trg_plaid_connections_first_use is missing, disabled or not as defined here';
  end if;
  if not has_table_privilege('service_role', v_plaid, 'SELECT') then
    raise exception 'public.plaid_connections: service_role lacks SELECT, so the first use would not be recorded';
  end if;
end
$$;

commit;
