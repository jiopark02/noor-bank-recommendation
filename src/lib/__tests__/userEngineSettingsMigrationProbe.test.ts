import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { CUSHION_FLOOR_MAX_CENTS, isFloorCents } from "../engineSettings";

/**
 * Source probe of the engine settings migration. It cannot run the SQL; it
 * holds the lines whose loss would open the table or the functions to client
 * roles, let a function resolve names through a search_path, let the floor
 * and the moment it was set change apart, or drop the check that rolls the
 * file back. Whether the file is applied, and whether its DO block passed, is
 * live state that only the database can answer.
 *
 * SQL line comments are stripped for every statement check, so a sentence in
 * the header cannot stand in for a statement. The header is read raw, once,
 * for the order it states.
 *
 * Mutations and the test each one turns red:
 *   a table or EXECUTE grant to anon or authenticated added       -> U1
 *   the client-role revoke, or the service_role grant, changed    -> U1
 *   a function revoke or EXECUTE grant removed                    -> U2
 *   RLS left off, or a policy added                               -> U3
 *   security invoker changed to security definer                  -> U4
 *   a set search_path line removed, or a name left unqualified    -> U4
 *   the cascade FK on user_id removed or pointed at public.users  -> U5
 *   updated_at left out of the conflict update, or a null accepted -> U6
 *   the FK's referenced column no longer checked                  -> U5
 *   the DO block, a function in it, or the transaction removed    -> U7
 *   the range check found by name only, not by its definition     -> U7
 *   the column or primary-key comparison removed                  -> U7
 *   the header's order sentence or reversal removed               -> U8
 *   the table's limit and the application's limit made to differ  -> U9
 */

const MIGRATION = path.resolve(
  __dirname,
  "../../../supabase/migrations/20261206120000_user_engine_settings.sql"
);

const raw = readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
const sql = raw.replace(/--[^\n]*/g, "");

const SET = "public.user_engine_settings_set(uuid, integer)";
const CLEAR = "public.user_engine_settings_clear(uuid)";
const FNS = [SET, CLEAR];
const NAMES = ["user_engine_settings_set", "user_engine_settings_clear"];

function occurrences(needle: string): number {
  return sql.split(needle).length - 1;
}

/** A function's body, between its opening and closing dollar quotes. */
function functionBody(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  const open = sql.indexOf("as $$", start);
  const close = sql.indexOf("$$;", open + 5);
  expect(open).toBeGreaterThan(start);
  expect(close).toBeGreaterThan(open);
  return sql.slice(open + 5, close);
}

/** The text from a function's create up to its body, its declared properties. */
function functionHead(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  const open = sql.indexOf("as $$", start);
  return sql.slice(start, open);
}

function doBlock(): string {
  const start = sql.indexOf("do $$");
  expect(start).toBeGreaterThan(-1);
  return sql.slice(start);
}

describe("engine settings migration", () => {
  it("U1 closes the table to PUBLIC, anon and authenticated, and grants service_role four table privileges", () => {
    expect(sql).toContain(
      "revoke all on table public.user_engine_settings from public, anon, authenticated;"
    );
    const revoke = sql.indexOf("revoke all on table public.user_engine_settings from service_role;");
    const grant = sql.indexOf(
      "grant select, insert, update, delete on table public.user_engine_settings to service_role;"
    );
    expect(revoke).toBeGreaterThan(-1);
    expect(grant).toBeGreaterThan(revoke);
    // One table grant and one EXECUTE grant per function, each to service_role.
    expect(occurrences("grant ")).toBe(3);
    expect(sql).not.toMatch(/grant [^;]*\bto\s+(?!service_role;)/);
    expect(sql).not.toMatch(/grant [^;]*\b(anon|authenticated)\b[^;]*;/);
  });

  it("U2 revokes EXECUTE from PUBLIC, anon and authenticated and grants it to service_role, on each function", () => {
    for (const fn of FNS) {
      expect(sql, fn).toContain(`revoke all on function ${fn}\n  from public, anon, authenticated;`);
      expect(sql, fn).toContain(`grant execute on function ${fn}\n  to service_role;`);
    }
  });

  it("U3 turns RLS on and creates no policy and no trigger", () => {
    expect(sql).toContain("alter table public.user_engine_settings enable row level security;");
    expect(sql.toLowerCase()).not.toContain("create policy");
    expect(sql.toLowerCase()).not.toContain("create trigger");
  });

  it("U4 declares every function SECURITY INVOKER with an empty search_path and qualified names", () => {
    for (const name of NAMES) {
      expect(functionHead(name), name).toContain("security invoker");
      expect(functionHead(name), name).toContain("set search_path = ''");
    }
    expect(occurrences("security invoker")).toBe(2);
    expect(occurrences("set search_path = ''")).toBe(2);
    expect(sql.toLowerCase()).not.toContain("security definer");
    expect(sql.match(/(^|[^.\w'])user_engine_settings\b(?!_)/g)).toBeNull();
    const set = functionBody("user_engine_settings_set");
    expect(set.match(/(^|[^.\w])now\(\)/g)).toBeNull();
    expect(set).toContain("pg_catalog.now()");
  });

  it("U5 user_id cascades from auth.users, and the DO block checks that it does", () => {
    expect(sql).toMatch(
      /\n  user_id\s+uuid primary key references auth\.users\(id\) on delete cascade,\n/
    );
    expect(sql).not.toContain("references public.users");
    const block = doBlock();
    expect(block).toContain("k.confrelid = 'auth.users'::regclass");
    expect(block).toContain("k.confdeltype = 'c'");
    expect(block).toContain("a.attname = 'user_id'");
    expect(block).toContain("and fa.attnum = k.confkey[1]");
    expect(block).toContain("and fa.attname = 'id'");
    expect(block).toMatch(/if not v_fk_ok then\s+raise exception/);
    expect(block).toContain("has_table_privilege(c.relowner, v_table, 'DELETE')");
  });

  it("U6 a save sets the floor and its moment in one statement, a clear deletes the user's row only, and neither accepts a null", () => {
    const set = functionBody("user_engine_settings_set");
    expect(set).toMatch(
      /insert into public\.user_engine_settings as s\s+\(user_id, cushion_floor_cents, updated_at\)\s+values\s+\(p_user_id, p_cushion_floor_cents, pg_catalog\.now\(\)\)\s+on conflict \(user_id\) do update\s+set cushion_floor_cents = excluded\.cushion_floor_cents,\s+updated_at = excluded\.updated_at;/
    );
    expect(set).toContain("if p_user_id is null or p_cushion_floor_cents is null then");
    expect(set).toMatch(/raise exception '[a-z_]+: invalid arguments'\s+using errcode = '22023'/);
    expect(set).toContain("return 'saved';");

    const clear = functionBody("user_engine_settings_clear");
    expect(clear).toMatch(
      /delete from public\.user_engine_settings s\s+where s\.user_id = p_user_id;/
    );
    expect(clear).toContain("if p_user_id is null then");
    expect(clear).toMatch(/raise exception '[a-z_]+: invalid arguments'\s+using errcode = '22023'/);
    expect(clear).toContain("return 'cleared';");
    expect(occurrences("delete from ")).toBe(1);
  });

  it("U7 runs in one transaction with a closing DO block that checks the table and every function", () => {
    expect(sql.trimStart().startsWith("begin;")).toBe(true);
    expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    expect(occurrences("do $$")).toBe(1);
    const block = doBlock();
    for (const fn of FNS) {
      expect(block, fn).toContain(`'${fn}'::regprocedure`);
    }
    expect(block).toContain("foreach v_fn in array v_fns loop");
    expect(block).toContain("has_function_privilege('anon', v_fn, 'EXECUTE')");
    expect(block).toContain("has_function_privilege('authenticated', v_fn, 'EXECUTE')");
    expect(block).toContain("has_function_privilege('service_role', v_fn, 'EXECUTE')");
    expect(block).toContain("if v_prosecdef then");
    expect(block).toContain(`'search_path=""' = any(v_proconfig)`);
    expect(block).toContain("relrowsecurity");
    expect(block).toContain("from pg_policy where polrelid = v_table");
    expect(block).toContain("a.grantee = 0");
    expect(block).toContain("unnest(array['anon', 'authenticated'])");
    expect(block).toContain("p.privilege not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')");
    // The range check is compared by its definition, not found by its name.
    expect(block).toContain("k.conname = 'user_engine_settings_cushion_floor_range'");
    expect(block).toMatch(
      /select pg_get_constraintdef\(k\.oid\) into v_check_def\s+from pg_constraint k\s+where k\.conrelid = v_table\s+and k\.contype = 'c'\s+and k\.conname = 'user_engine_settings_cushion_floor_range';/
    );
    expect(block).toMatch(
      /if v_check_def is distinct from v_check_expected then\s+raise exception/
    );
    expect(block).toMatch(/if v_checks <> 1 then\s+raise exception/);
    // The columns and the primary key are compared too.
    expect(block).toContain(
      "'user_id uuid not null, cushion_floor_cents integer not null, updated_at timestamp with time zone not null'"
    );
    expect(block).toMatch(/if v_columns is distinct from\s+'user_id uuid not null,[^']*' then\s+raise exception/);
    expect(block).toContain("and i.indisprimary");
    expect(block).toContain("and i.indnkeyatts = 1");
  });

  it("U8 the header states that the file is applied before the code that uses the table, and how to reverse it", () => {
    const header = raw.slice(0, raw.indexOf("begin;"));
    expect(header).toMatch(
      /applied before the code that reads or writes the\s*\n?--\s*table is deployed/
    );
    for (const fn of FNS) {
      expect(header, fn).toContain(`drop function if exists ${fn};`);
    }
    expect(header).toContain("drop table if exists public.user_engine_settings;");
  });

  it("U9 the table's limit on the floor is the application's limit", () => {
    const check = sql.match(
      /constraint user_engine_settings_cushion_floor_range\s+check \(cushion_floor_cents >= 0 and cushion_floor_cents <= (\d+)\)/
    );
    expect(check).not.toBeNull();
    expect(Number((check as RegExpMatchArray)[1])).toBe(CUSHION_FLOOR_MAX_CENTS);
    // The definition the DO block expects carries the same limit.
    const expected = sql.match(
      /v_check_expected constant text :=\s+'CHECK \(\(\(cushion_floor_cents >= 0\) AND \(cushion_floor_cents <= (\d+)\)\)\)';/
    );
    expect(expected).not.toBeNull();
    expect(Number((expected as RegExpMatchArray)[1])).toBe(CUSHION_FLOOR_MAX_CENTS);
    // The limit fits the column's integer type.
    expect(sql).toMatch(/\n  cushion_floor_cents\s+integer not null,\n/);
    expect(CUSHION_FLOOR_MAX_CENTS).toBeLessThanOrEqual(2147483647);

    expect(isFloorCents(0)).toBe(true);
    expect(isFloorCents(CUSHION_FLOOR_MAX_CENTS)).toBe(true);
    expect(isFloorCents(CUSHION_FLOOR_MAX_CENTS + 1)).toBe(false);
    expect(isFloorCents(-1)).toBe(false);
    expect(isFloorCents(1.5)).toBe(false);
    expect(isFloorCents(Number.NaN)).toBe(false);
    expect(isFloorCents("500")).toBe(false);
    expect(isFloorCents(null)).toBe(false);
  });
});
