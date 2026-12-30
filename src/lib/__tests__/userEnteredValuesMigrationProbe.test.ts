import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";

/**
 * Source probe of the migration for the first use, the tax answers, the days
 * a user was asked and the planned expenses. It cannot run the SQL; it holds
 * the lines whose loss would open a table or a function to client roles, make
 * a failed first-use record fail a bank connection, or change stored values
 * when the file is applied again. Whether it is applied is live state.
 *
 * Mutations and the test each one turns red:
 *   a revoke removed, or a grant to another role or of more added -> V1
 *   a function revoke or grant removed, or security definer used  -> V2
 *   RLS left off, a policy added, or a cascade removed            -> V3
 *   the trigger's exception block or its lock_timeout removed, or
 *   anything but the SQLSTATE put in its warning                  -> V4
 *   the fill run on every application, or allowed to overwrite    -> V5
 *   a table, a function or the trigger missing from the closing
 *   check or from the reversal                                    -> V6
 *   the row limit, or the order of lock, repeat check and count,
 *   changed                                                       -> V7
 *   a repeated answer undoing a confirmation, or a changed one
 *   keeping it                                                    -> V8
 *   an answer confirmed without its lock or its comparison, or an
 *   earlier confirmation moved                                    -> V9
 *   a choice of one kind allowed to the other, or the rules on the
 *   kind, the one answer per kind or the order of moments removed -> V10
 *   created_at or the id written by a changed expense             -> V11
 *   the kind of a question left out of the key or of the repeat
 *   check, given a default, or its values changed                 -> V12
 */

const raw = readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261231120000_user_entered_values.sql"),
  "utf8"
).replace(/\r\n/g, "\n");
const sql = raw.replace(/--[^\n]*/g, "");

const TABLES: Record<string, string> = {
  user_first_use: "select, insert",
  user_tax_answers: "select, insert, update",
  user_tax_question_days: "select, insert",
  user_planned_expenses: "select, insert, delete",
};

const FUNCTIONS = [
  "public.user_first_use_fix_date(uuid, date)",
  "public.user_tax_answer_save(uuid, date, text, text, bigint)",
  "public.user_tax_answer_confirm(uuid, date, text, text, bigint)",
  "public.user_tax_question_day_add(uuid, date, text, date)",
  "public.user_planned_expense_add(uuid, uuid, text, bigint, date, boolean)",
  "public.user_planned_expense_update(uuid, uuid, text, bigint, date, boolean)",
  "public.user_planned_expense_delete(uuid, uuid)",
];
const TRIGGER_FUNCTION = "public.user_first_use_on_connection()";

function body(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf("\n$$;", start));
}

const closing = sql.slice(sql.lastIndexOf("do $$"));

describe("user-entered values migration", () => {
  it("V1 closes every table to client roles and grants service_role exactly what is used", () => {
    for (const [table, granted] of Object.entries(TABLES)) {
      expect(sql, table).toContain(
        `revoke all on table public.${table} from public, anon, authenticated, service_role;`
      );
      expect(sql, table).toContain(`grant ${granted} on table public.${table} to service_role;`);
    }
    expect(sql).toContain(
      "grant update (first_used_date) on table public.user_first_use to service_role;"
    );
    expect(sql).toContain(
      "grant update (label, amount_cents, expense_date, is_april_tax)\n  on table public.user_planned_expenses to service_role;"
    );
    // Four tables, two of them with a column grant, and seven functions.
    expect(sql.match(/\ngrant /g)).toHaveLength(13);
    expect(sql).not.toMatch(/\ngrant [^;]*\bto\s+(?!service_role;)/);
  });

  it("V2 closes every function, runs each as its caller with an empty search_path", () => {
    for (const fn of FUNCTIONS) {
      expect(sql, fn).toContain(`revoke all on function ${fn}\n  from public, anon, authenticated;`);
      expect(sql, fn).toContain(`grant execute on function ${fn}\n  to service_role;`);
    }
    expect(sql).toContain(
      `revoke all on function ${TRIGGER_FUNCTION}\n  from public, anon, authenticated, service_role;`
    );
    const heads = sql.match(/create or replace function[\s\S]*?as \$\$/g) ?? [];
    expect(heads).toHaveLength(8);
    for (const head of heads) {
      expect(head).toContain("security invoker");
      expect(head).toContain("set search_path = ''");
    }
    expect(sql.toLowerCase()).not.toContain("security definer");
  });

  it("V3 turns RLS on with no policy, and every row goes with its user", () => {
    for (const table of Object.keys(TABLES)) {
      expect(sql, table).toContain(`alter table public.${table} enable row level security;`);
      const create = sql.slice(sql.indexOf(`create table if not exists public.${table} (`));
      expect(create.slice(0, create.indexOf("\n);")), table).toContain(
        "references public.users(id) on delete cascade"
      );
    }
    expect(sql.toLowerCase()).not.toContain("create policy");
  });

  it("V4 a failure to record the first use is a warning with the SQLSTATE only, never an error", () => {
    const trigger = body("user_first_use_on_connection");
    expect(trigger).toContain("set lock_timeout = '1s'");
    expect(trigger).toMatch(
      /begin\s+begin\s+insert into public\.user_first_use [\s\S]*?on conflict \(user_id\) do nothing;\s+exception when others then\s+raise warning '[^'%]*%', sqlstate;\s+end;\s+return null;\s+end$/
    );
    expect(trigger).not.toContain("raise exception");
    expect(trigger.toLowerCase()).not.toContain("sqlerrm");
  });

  it("V5 applied again, it keeps every table and fills existing users only when it created the table", () => {
    expect(sql.match(/\ncreate table /g)).toHaveLength(4);
    expect(sql.match(/\ncreate table if not exists /g)).toHaveLength(4);
    expect(sql).not.toMatch(/\b(drop table|truncate|alter column|drop column)\b/);
    const flag = sql.indexOf("case when to_regclass('public.user_first_use') is null then 'yes'");
    expect(flag).toBeGreaterThan(-1);
    expect(flag).toBeLessThan(sql.indexOf("create table if not exists public.user_first_use ("));
    expect(sql).toMatch(
      /if current_setting\('user_first_use\.table_is_new'\) = 'yes' then\s+insert into public\.user_first_use [\s\S]*?from public\.users u\s+on conflict \(user_id\) do nothing;\s+end if;/
    );
  });

  it("V6 the closing check and the reversal cover every table, function and the trigger", () => {
    const header = raw.slice(0, raw.indexOf("\nbegin;"));
    for (const table of Object.keys(TABLES)) {
      expect(closing, table).toContain(`'public.${table}',`);
      expect(header, table).toContain(`drop table if exists public.${table};`);
    }
    for (const fn of FUNCTIONS.concat([TRIGGER_FUNCTION])) {
      expect(closing, fn).toContain(`('${fn}',`);
      expect(header, fn).toContain(`drop function if exists ${fn};`);
    }
    expect(closing).toContain("CREATE TRIGGER trg_plaid_connections_first_use AFTER INSERT");
    expect(header).toContain("drop trigger if exists trg_plaid_connections_first_use");
    expect(sql.trimStart().startsWith("begin;")).toBe(true);
    expect(sql.trimEnd().endsWith("commit;")).toBe(true);
  });

  it("V7 an expense is counted under the user's lock, after a repeated request is recognised", () => {
    const add = body("user_planned_expense_add");
    expect(add).toContain("v_max_rows constant integer := 50;");
    const lock = add.indexOf("pg_advisory_xact_lock(");
    const repeat = add.indexOf("into v_same");
    const count = add.indexOf("into v_count");
    expect(lock).toBeGreaterThan(-1);
    expect(repeat).toBeGreaterThan(lock);
    expect(count).toBeGreaterThan(repeat);
    expect(add.indexOf("insert into public.user_planned_expenses")).toBeGreaterThan(count);
  });

  it("V8 a save writes only a changed answer or unsure, and then removes the confirmation", () => {
    expect(body("user_tax_answer_save")).toMatch(
      /on conflict \(user_id, due_date, kind\) do update\s+set choice = excluded\.choice,\s+amount_cents = excluded\.amount_cents,\s+answered_at = excluded\.answered_at,\s+confirmed_at = null\s+where t\.choice <> excluded\.choice\s+or t\.amount_cents is distinct from excluded\.amount_cents\s+or excluded\.choice = 'unsure';\s+if found then\s+return 'saved';\s+end if;\s+return 'unchanged';/
    );
  });

  it("V9 a confirmation compares the locked answer, keeps an earlier moment, and is never before the answer", () => {
    expect(body("user_tax_answer_confirm")).toMatch(
      /select t\.choice = p_choice and t\.amount_cents is not distinct from p_amount_cents,[\s\S]*?for update;\s+if not found then\s+return 'missing';\s+end if;\s+if not v_same then\s+return 'changed';\s+end if;\s+if v_confirmed_at is not null then\s+return 'already_confirmed';\s+end if;\s+update public\.user_tax_answers t\s+set confirmed_at = greatest\(pg_catalog\.now\(\), t\.answered_at\)\s+where t\.user_id = p_user_id\s+and t\.due_date = p_due_date\s+and t\.kind = p_kind;\s+return 'confirmed';/
    );
  });

  it("V10 the table holds one answer per kind, each kind to its own choices, and no early confirmation", () => {
    expect(sql).toMatch(
      /\(kind = 'tax_due' and choice in \('amount', 'none', 'refund', 'paid', 'unsure'\)\)\s+or \(kind = 'tax_complete' and choice in \('amount', 'complete'\)\)/
    );
    expect(sql).toContain("kind          text not null default 'tax_due',");
    expect(sql).toContain("check (kind in ('tax_due', 'tax_complete'))");
    expect(sql).toContain("check (confirmed_at >= answered_at)");
    expect(sql).toContain("unique (user_id, due_date, kind)");
  });

  it("V12 each kind of question keeps its own row for a day, and must be named", () => {
    const start = sql.indexOf("create table if not exists public.user_tax_question_days (");
    const table = sql.slice(start, sql.indexOf("\n);", start));
    expect(table).toMatch(/\n  kind +text not null,\n/);
    expect(table).toContain("check (kind in ('tax_due', 'tax_complete', 'confirm'))");
    expect(table).toContain("primary key (user_id, due_date, kind, asked_on)");
    const add = body("user_tax_question_day_add");
    expect(add).toMatch(
      /p_kind is null[\s\S]*?insert into public\.user_tax_question_days \(user_id, due_date, kind, asked_on\)\s+values \(p_user_id, p_due_date, p_kind, p_asked_on\)\s+on conflict \(user_id, due_date, kind, asked_on\) do nothing;/
    );
  });

  it("V11 a changed expense keeps its id, its user and the moment it was added", () => {
    const update = body("user_planned_expense_update");
    expect(update).toMatch(
      /set label = p_label,\s+amount_cents = p_amount_cents,\s+expense_date = p_expense_date,\s+is_april_tax = p_is_april_tax\s+where e\.user_id = p_user_id\s+and e\.id = p_id;/
    );
    expect(update).not.toContain("created_at");
  });
});
