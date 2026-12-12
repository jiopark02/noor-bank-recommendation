import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";

/**
 * Source probe of the migration that stores a Plaid connection under a
 * per-user lock. It cannot run the SQL; it holds the lines whose loss would
 * let two exchanges of the same user both pass the limit, take the limit from
 * anywhere but the argument, open the function to client roles, let it
 * resolve names through a search_path, or drop the check that rolls the file
 * back. Whether the file is applied, and whether its DO block passed, is live
 * state that only the database can answer; whether a second call for the
 * same user really waits and then answers limit_reached is checked with SQL
 * against a database.
 *
 * SQL line comments are stripped for every statement check, so a sentence in
 * the header cannot stand in for a statement. The header is read raw, once,
 * for the order it states.
 *
 * Mutations and the test each one turns red:
 *   security invoker changed to security definer                -> S1
 *   the set search_path or set lock_timeout line removed           -> S2
 *   a table reference or a catalog function left unqualified       -> S3
 *   the advisory lock removed, or moved after the count            -> S4
 *   the lock keyed on anything but the user                        -> S4
 *   the comparison changed from >= to >                            -> S5
 *   the limit taken from a literal instead of the argument         -> S5
 *   the count filtered by status                                   -> S5
 *   the argument check removed                                     -> S6
 *   the insert moved before the count, or a second write added     -> S7
 *   the EXECUTE revoke removed, or EXECUTE granted to a client role -> S8
 *   a grant to any role but service_role                           -> S8
 *   the DO block's column, definition or ACL check removed         -> S9
 *   the DO block or the transaction removed                        -> S9
 *   the header's order sentence or reversal removed                -> S10
 */

const MIGRATION = path.resolve(
  __dirname,
  "../../../supabase/migrations/20261214120000_plaid_connection_store.sql"
);

const raw = readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
const sql = raw.replace(/--[^\n]*/g, "");

const FN = "public.plaid_connection_store(uuid, text, text, text, text, integer)";

function occurrences(needle: string): number {
  return sql.split(needle).length - 1;
}

function functionHeader(): string {
  const start = sql.indexOf("create or replace function public.plaid_connection_store(");
  expect(start).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf("as $$", start));
}

function functionBody(): string {
  const start = sql.indexOf("create or replace function public.plaid_connection_store(");
  const open = sql.indexOf("as $$", start);
  const close = sql.indexOf("$$;", open + 5);
  expect(open).toBeGreaterThan(start);
  expect(close).toBeGreaterThan(open);
  return sql.slice(open + 5, close);
}

function doBlock(): string {
  const start = sql.indexOf("do $$");
  expect(start).toBeGreaterThan(-1);
  return sql.slice(start);
}

describe("plaid connection store migration", () => {
  it("S1 declares the function SECURITY INVOKER, never DEFINER", () => {
    expect(occurrences("security invoker")).toBe(1);
    expect(functionHeader()).toContain("security invoker");
    expect(sql.toLowerCase()).not.toContain("security definer");
  });

  it("S2 pins an empty search_path and its own lock_timeout of 2s", () => {
    const header = functionHeader();
    expect(header).toContain("set search_path = ''");
    expect(header).toContain("set lock_timeout = '2s'");
    expect(header).toMatch(/returns text\s+language plpgsql\s+volatile/);
  });

  it("S3 qualifies the table and every catalog function it calls", () => {
    const body = functionBody();
    expect(body.match(/(^|[^.\w])plaid_connections\b(?!:)/g)).toBeNull();
    expect(body).toContain("from public.plaid_connections c");
    expect(body).toContain("insert into public.plaid_connections");
    expect(body.match(/(^|[^.\w])(pg_advisory_xact_lock|hashtextextended|count)\(/g)).toBeNull();
  });

  it("S4 takes the user's advisory lock before it counts the user's rows", () => {
    const body = functionBody();
    const lock = body.indexOf(
      "perform pg_catalog.pg_advisory_xact_lock(\n    pg_catalog.hashtextextended('plaid_connections:' || p_user_id::text, 0));"
    );
    const count = body.indexOf("select pg_catalog.count(*)");
    expect(lock).toBeGreaterThan(-1);
    expect(count).toBeGreaterThan(lock);
    expect(body.split("pg_advisory_xact_lock").length - 1).toBe(1);
    // Transaction-scoped: released at commit, never held past the call.
    expect(body).not.toMatch(/pg_advisory_lock\(|pg_advisory_unlock/);
  });

  it("S5 refuses at the limit with >=, against the argument, counting every row of the user", () => {
    const body = functionBody();
    expect(body).toMatch(
      /select pg_catalog\.count\(\*\)\s+into v_count\s+from public\.plaid_connections c\s+where c\.user_id = p_user_id;/
    );
    expect(body).toMatch(
      /if v_count >= p_max_connections then\s+return 'limit_reached';\s+end if;/
    );
    expect(body).not.toMatch(/v_count\s*>\s*p_max_connections/);
    expect(body).not.toMatch(/v_count\s*>=?\s*\d/);
    expect(body).not.toMatch(/c\.status/);
  });

  it("S6 refuses a null argument or a limit below 1 with 22023", () => {
    const body = functionBody();
    expect(body).toMatch(
      /if p_user_id is null\s+or p_access_token is null\s+or p_item_id is null\s+or p_institution_name is null\s+or p_institution_id is null\s+or p_max_connections is null or p_max_connections < 1 then\s+raise exception/
    );
    expect(body).toContain("using errcode = '22023'");
    expect(body.indexOf("using errcode = '22023'")).toBeLessThan(
      body.indexOf("pg_advisory_xact_lock")
    );
  });

  it("S7 writes one row, after the count, and answers stored", () => {
    const body = functionBody();
    expect(body.match(/\b(insert|update|delete)\s+(into\s+|from\s+)?public\./g)).toEqual([
      "insert into public.",
    ]);
    expect(body.indexOf("insert into public.plaid_connections")).toBeGreaterThan(
      body.indexOf("return 'limit_reached';")
    );
    expect(body).toMatch(
      /\(user_id, access_token, item_id, institution_name, institution_id, status\)\s+values\s+\(p_user_id, p_access_token, p_item_id, p_institution_name, p_institution_id, 'active'\);\s+return 'stored';/
    );
    expect(body).not.toMatch(/returning/);
  });

  it("S8 EXECUTE is revoked from PUBLIC, anon and authenticated and granted to service_role only", () => {
    expect(sql).toContain(`revoke all on function ${FN}\n  from public, anon, authenticated;`);
    expect(sql).toContain(`grant execute on function ${FN}\n  to service_role;`);
    expect(sql.indexOf(`revoke all on function ${FN}`)).toBeLessThan(
      sql.indexOf(`grant execute on function ${FN}`)
    );
    const grants = sql.match(/\bgrant [^;]*;/g) ?? [];
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatch(/\s+to service_role;$/);
    // No table privilege is granted or revoked by this file.
    expect(sql).not.toMatch(/on table/);
  });

  it("S9 runs in one transaction with a closing DO block that checks columns, definition and the expanded ACL", () => {
    expect(sql.trimStart().startsWith("begin;")).toBe(true);
    expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    expect(occurrences("do $$")).toBe(1);
    const block = doBlock();
    expect(block).toContain(`'${FN}'::regprocedure`);
    // Columns: user_id uuid, and the others as the function writes them.
    expect(block).toContain("or v_columns[6] <> 'user_id uuid' then");
    expect(block).toContain("or v_columns[1] <> 'access_token text'");
    expect(block).toMatch(/and a\.attnotnull\s+and not a\.atthasdef/);
    // The privileges the INVOKER function needs from its caller.
    expect(block).toContain("has_table_privilege('service_role', v_table, 'INSERT')");
    expect(block).toContain("has_sequence_privilege('service_role', v_sequence, 'USAGE')");
    // Definition.
    expect(block).toContain("p.proname = 'plaid_connection_store'");
    expect(block).toMatch(/if v_overloads <> 1 then\s+raise exception/);
    expect(block.replace(/\s+/g, " ")).toContain(
      "'p_user_id uuid, p_access_token text, p_item_id text, p_institution_name text, p_institution_id text, p_max_connections integer' then raise exception"
    );
    expect(block).toMatch(/if v_result is distinct from 'text' then\s+raise exception/);
    expect(block).toMatch(/if v_lang is distinct from 'plpgsql' then\s+raise exception/);
    expect(block).toMatch(/if v_volatile is distinct from 'v' then\s+raise exception/);
    expect(block).toMatch(/if v_prosecdef then\s+raise exception/);
    expect(block).toContain(`not ('search_path=""' = any(v_proconfig))`);
    expect(block).toContain(`not ('lock_timeout=2s' = any(v_proconfig))`);
    // Expanded ACL, compared whole.
    expect(block).toContain("from aclexplode(v_proacl) a");
    expect(block).toMatch(/if v_proacl is null then\s+raise exception/);
    expect(block).toMatch(
      /if v_acl is distinct from array\['OWNER EXECUTE', 'service_role EXECUTE'\] then\s+raise exception/
    );
    expect(block).toContain("has_function_privilege('anon', v_fn, 'EXECUTE')");
    expect(block).toContain("has_function_privilege('authenticated', v_fn, 'EXECUTE')");
    expect(block).toContain("has_function_privilege('service_role', v_fn, 'EXECUTE')");
  });

  it("S10 the header states that the file is applied before the code that calls it, and how to reverse it", () => {
    const header = raw.slice(0, raw.indexOf("begin;"));
    expect(header).toMatch(
      /this\s*\n?(--\s*)?file is applied before the code that calls the function is deployed/
    );
    expect(header).toContain(`drop function if exists ${FN};`);
  });
});
