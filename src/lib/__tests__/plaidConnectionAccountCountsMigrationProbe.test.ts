import { describe, it, expect } from "vitest";
import { createHash } from "crypto";
import { readFileSync } from "fs";
import path from "path";

/**
 * Source probe of the migration that records each Plaid connection's account
 * count and stores a new connection under the per-user lock with that count.
 * It cannot run the SQL; it holds the lines whose loss would let two
 * exchanges of the same user both pass a limit, decide the answers in another
 * order, write on a refusal, ignore the enforcement argument, open either
 * function to client roles, let it resolve names through a search_path, or
 * drop the check that rolls the file back. Whether the file is applied, and
 * whether its DO block passed, is live state that only the database can
 * answer; whether a call really waits for another call of the same user and
 * answers as stated is checked with SQL against a database.
 *
 * SQL line comments are stripped for every statement check, so a sentence in
 * the header cannot stand in for a statement. The header is read raw, once,
 * for the order and reversal it states.
 *
 * Mutations and the test each one turns red:
 *   either lock key changed from the store function's string        -> A1
 *   the lock removed from either function, or moved after a read    -> A1
 *   the answers reordered (limit, unknown, account limit, insert)   -> A2
 *   the account comparison changed from > to >=                     -> A2
 *   the account limit taken from a literal or from p_max_connections -> A2
 *   the account answers moved outside the enforcement branch        -> A3
 *   the inserted count taken from anything but the argument         -> A3
 *   a null count accepted while the limit is enforced               -> A4
 *   a negative count or a limit below 1 accepted                    -> A4
 *   the set function writing another column, or a second write      -> A5
 *   EXECUTE granted to a client role, or the revoke removed         -> A6
 *   security definer, or the search_path / lock_timeout line removed -> A7
 *   the column made NOT NULL, given a default, or its check removed -> A8
 *   the DO block's column, privilege, definition or ACL check removed -> A9
 *   the header's order sentence or reversal removed                 -> A10
 *   a body changed without its md5 in the DO block, or the reverse  -> A11
 *   carriage returns no longer dropped before the md5               -> A11
 *   the constraint compared by parts again                          -> A12
 *   the strictness, defaults, set-returning or owner check removed  -> A12
 *   grant option left out of the ACL entries                        -> A12
 */

const MIGRATION = path.resolve(
  __dirname,
  "../../../supabase/migrations/20261216120000_plaid_connection_account_counts.sql"
);

const raw = readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
const sql = raw.replace(/--[^\n]*/g, "");

const STORE = "public.plaid_connection_store_counted(uuid, text, text, text, text, integer, integer, integer, boolean)";
const SET = "public.plaid_connection_account_count_set(uuid, text, integer)";
const LOCK =
  "perform pg_catalog.pg_advisory_xact_lock(\n    pg_catalog.hashtextextended('plaid_connections:' || p_user_id::text, 0));";

function functionHeader(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf("as $$", start));
}

function functionBody(name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  const open = sql.indexOf("as $$", start);
  const close = sql.indexOf("$$;", open + 5);
  expect(start).toBeGreaterThan(-1);
  expect(close).toBeGreaterThan(open);
  return sql.slice(open + 5, close);
}

function doBlock(): string {
  const start = sql.indexOf("do $$");
  expect(start).toBeGreaterThan(-1);
  return sql.slice(start);
}

const storeBody = () => functionBody("plaid_connection_store_counted");
const setBody = () => functionBody("plaid_connection_account_count_set");

describe("plaid connection account counts migration", () => {
  it("A1 both functions take the store function's lock key, once, before any read or write", () => {
    // The key string of 20261214120000_plaid_connection_store.sql, verbatim:
    // a different key would let a call of the old function and one of these
    // run at once for the same user.
    const old = readFileSync(
      path.resolve(__dirname, "../../../supabase/migrations/20261214120000_plaid_connection_store.sql"),
      "utf8"
    ).replace(/\r\n/g, "\n");
    expect(old).toContain(LOCK);
    for (const body of [storeBody(), setBody()]) {
      const lock = body.indexOf(LOCK);
      expect(lock).toBeGreaterThan(-1);
      expect(body.split("pg_advisory_xact_lock").length - 1).toBe(1);
      const firstRead = body.search(/\b(select|update|insert)\b/);
      expect(firstRead).toBeGreaterThan(lock);
      expect(body).not.toMatch(/pg_advisory_lock\(|pg_advisory_unlock/);
    }
  });

  it("A2 the store decides limit, then unknown, then the account limit with >, then inserts", () => {
    const body = storeBody();
    expect(body).toMatch(
      /select pg_catalog\.count\(\*\),\s+pg_catalog\.count\(\*\) filter \(where c\.account_count is null\),\s+coalesce\(pg_catalog\.sum\(c\.account_count\), 0\)\s+into v_count, v_unknown, v_accounts\s+from public\.plaid_connections c\s+where c\.user_id = p_user_id;/
    );
    const limit = body.indexOf("if v_count >= p_max_connections then\n    return 'limit_reached';");
    const unknown = body.indexOf("if v_unknown > 0 then\n      return 'account_count_unknown';");
    const accounts = body.indexOf(
      "if v_accounts + p_account_count > p_max_accounts then\n      return 'account_limit_reached';"
    );
    const insert = body.indexOf("insert into public.plaid_connections");
    expect(limit).toBeGreaterThan(-1);
    expect(unknown).toBeGreaterThan(limit);
    expect(accounts).toBeGreaterThan(unknown);
    expect(insert).toBeGreaterThan(accounts);
    expect(body).not.toMatch(/v_accounts \+ p_account_count >= /);
    expect(body).not.toMatch(/p_max_connections\s*\)?\s*then\s+return 'account_limit_reached'/);
    expect(body).not.toMatch(/(v_count|v_accounts \+ p_account_count)\s*>=?\s*\d/);
    expect(body).not.toMatch(/c\.status/);
  });

  it("A3 the two account answers sit inside the enforcement branch; the insert writes the argument's count either way", () => {
    const body = storeBody();
    expect(body).toMatch(
      /if p_enforce_account_limit then\s+if v_unknown > 0 then\s+return 'account_count_unknown';\s+end if;\s+if v_accounts \+ p_account_count > p_max_accounts then\s+return 'account_limit_reached';\s+end if;\s+end if;\s+insert into public\.plaid_connections/
    );
    expect(body.split("account_count_unknown").length - 1).toBe(1);
    expect(body.split("account_limit_reached").length - 1).toBe(1);
    expect(body).toMatch(
      /\(user_id, access_token, item_id, institution_name, institution_id, status, account_count\)\s+values\s+\(p_user_id, p_access_token, p_item_id, p_institution_name, p_institution_id, 'active', p_account_count\);\s+return 'stored';/
    );
    expect(body.match(/\b(insert|update|delete)\s+(into\s+|from\s+)?public\./g)).toEqual([
      "insert into public.",
    ]);
    expect(body).not.toMatch(/returning/);
  });

  it("A4 the argument checks refuse with 22023 before the lock", () => {
    const store = storeBody();
    expect(store).toMatch(
      /or p_max_connections is null or p_max_connections < 1\s+or p_max_accounts is null or p_max_accounts < 1\s+or p_enforce_account_limit is null\s+or p_account_count < 0\s+or \(p_account_count is null and p_enforce_account_limit\) then\s+raise exception/
    );
    const set = setBody();
    expect(set).toMatch(
      /if p_user_id is null\s+or p_item_id is null\s+or p_account_count is null or p_account_count < 0 then\s+raise exception/
    );
    for (const body of [store, set]) {
      expect(body).toContain("using errcode = '22023'");
      expect(body.indexOf("using errcode = '22023'")).toBeLessThan(body.indexOf("pg_advisory_xact_lock"));
    }
  });

  it("A5 the set function writes account_count only, on the caller's row for the item, and answers by row count", () => {
    const body = setBody();
    expect(body.match(/\b(insert|update|delete)\s+(into\s+|from\s+)?public\./g)).toEqual([
      "update public.",
    ]);
    expect(body).toMatch(
      /update public\.plaid_connections c\s+set account_count = p_account_count\s+where c\.user_id = p_user_id\s+and c\.item_id = p_item_id\s+and c\.account_count is distinct from p_account_count;\s+get diagnostics v_updated = row_count;/
    );
    expect(body).toMatch(/if v_updated > 0 then\s+return 'updated';/);
    expect(body).toMatch(/return 'unchanged';[\s\S]*return 'not_found';/);
    expect(body).not.toMatch(/limit_reached|p_max_/);
  });

  it("A6 EXECUTE on each function is revoked from client roles and granted to service_role only", () => {
    for (const fn of [STORE, SET]) {
      expect(sql).toContain(`revoke all on function ${fn}\n  from public, anon, authenticated;`);
      expect(sql).toContain(`grant execute on function ${fn}\n  to service_role;`);
      expect(sql.indexOf(`revoke all on function ${fn}`)).toBeLessThan(
        sql.indexOf(`grant execute on function ${fn}`)
      );
    }
    const grants = sql.match(/\bgrant [^;]*;/g) ?? [];
    expect(grants).toHaveLength(2);
    for (const grant of grants) expect(grant).toMatch(/\s+to service_role;$/);
    expect(sql).not.toMatch(/on table/);
  });

  it("A7 both functions are SECURITY INVOKER plpgsql with an empty search_path and a 2s lock_timeout", () => {
    expect(sql.toLowerCase()).not.toContain("security definer");
    for (const name of ["plaid_connection_store_counted", "plaid_connection_account_count_set"]) {
      const header = functionHeader(name);
      expect(header).toMatch(/returns text\s+language plpgsql\s+volatile\s+security invoker\s+set search_path = ''\s+set lock_timeout = '2s'/);
      const body = functionBody(name);
      expect(body.match(/(^|[^.\w])plaid_connections\b(?!:)/g)).toBeNull();
      expect(body.match(/(^|[^.\w])(pg_advisory_xact_lock|hashtextextended|count|sum)\(/g)).toBeNull();
    }
  });

  it("A8 the column is a nullable integer with no default, and negative counts are refused by a check", () => {
    expect(sql).toContain("alter table public.plaid_connections\n  add column if not exists account_count integer;");
    expect(sql).not.toMatch(/account_count integer (not null|default)/);
    expect(sql).toMatch(
      /add constraint plaid_connections_account_count_nonnegative\s+check \(account_count is null or account_count >= 0\);/
    );
    // No statement outside the functions writes the column: the file fills in
    // no existing row.
    const outside = sql.replace(/as \$\$[\s\S]*?\$\$;/g, "").replace(/do \$\$[\s\S]*\$\$;/, "");
    expect(outside).not.toMatch(/\b(update|insert into)\b/);
  });

  it("A9 one transaction, with a closing DO block that checks the column, privileges, definitions and expanded ACLs", () => {
    expect(sql.trimStart().startsWith("begin;")).toBe(true);
    expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    expect(sql.split("do $$").length - 1).toBe(1);
    const block = doBlock();
    expect(block).toContain(`'${STORE}'::regprocedure`);
    expect(block).toContain(`'${SET}'::regprocedure`);
    expect(block).toContain("foreach v_fn in array array[v_store, v_set] loop");
    expect(block).toContain("or v_columns[2] <> 'account_count integer'");
    expect(block).toContain("or v_columns[7] <> 'user_id uuid' then");
    expect(block).toContain("raise exception 'public.plaid_connections.account_count: expected nullable'");
    expect(block).toContain("k.conname = 'plaid_connections_account_count_nonnegative'");
    expect(block).toMatch(/and a\.attnotnull\s+and not a\.atthasdef/);
    expect(block).toContain("has_table_privilege('service_role', v_table, 'INSERT')");
    expect(block).toContain("has_column_privilege('service_role', v_table, 'account_count', 'UPDATE')");
    expect(block).toContain("has_sequence_privilege('service_role', v_sequence, 'USAGE')");
    expect(block).toMatch(/if v_overloads <> 1 then\s+raise exception/);
    expect(block.replace(/\s+/g, " ")).toContain(
      "'p_user_id uuid, p_access_token text, p_item_id text, p_institution_name text, p_institution_id text, p_max_connections integer, p_account_count integer, p_max_accounts integer, p_enforce_account_limit boolean'"
    );
    expect(block).toContain("'p_user_id uuid, p_item_id text, p_account_count integer'");
    expect(block).toMatch(/if v_args is distinct from v_expected_args then\s+raise exception/);
    expect(block).toMatch(/if v_result is distinct from 'text' then\s+raise exception/);
    expect(block).toMatch(/if v_lang is distinct from 'plpgsql' then\s+raise exception/);
    expect(block).toMatch(/if v_volatile is distinct from 'v' then\s+raise exception/);
    expect(block).toMatch(/if v_prosecdef then\s+raise exception/);
    expect(block).toContain(`not ('search_path=""' = any(v_proconfig))`);
    expect(block).toContain(`not ('lock_timeout=2s' = any(v_proconfig))`);
    expect(block).toMatch(/if v_proacl is null then\s+raise exception/);
    expect(block).toMatch(
      /if v_acl is distinct from array\['OWNER EXECUTE', 'service_role EXECUTE'\] then\s+raise exception/
    );
    expect(block).toContain("has_function_privilege('anon', v_fn, 'EXECUTE')");
    expect(block).toContain("has_function_privilege('authenticated', v_fn, 'EXECUTE')");
    expect(block).toContain("has_function_privilege('service_role', v_fn, 'EXECUTE')");
    // Each check sits inside the loop, so it runs for both functions.
    const loop = block.slice(block.indexOf("foreach v_fn"), block.indexOf("end loop;"));
    expect(loop).toContain("from aclexplode(v_proacl) a");
    expect(loop).toContain("if v_prosecdef then");
  });

  it("A10 the header states the deploy order, that the old function stays, and how to reverse it", () => {
    const header = raw.slice(0, raw.indexOf("begin;"));
    expect(header).toMatch(
      /this file is applied before the code that calls either function is\s*\n?(--\s*)?deployed/
    );
    expect(header).toContain(`drop function if exists ${STORE};`);
    expect(header).toContain(`drop function if exists ${SET};`);
    expect(header).toContain("alter table public.plaid_connections drop column if exists account_count;");
    expect(header).toContain("plaid_connection_store is left as it is");
    expect(sql).not.toMatch(/drop function/);
  });

  it("A11 the DO block expects the md5 of each body as this file writes it, carriage returns dropped", () => {
    // What the server stores as prosrc: everything between the dollar quotes,
    // comments included, so this reads the file with its comments.
    const md5OfBody = (name: string) => {
      const start = raw.indexOf(`create or replace function public.${name}(`);
      const open = raw.indexOf("as $$", start) + "as $$".length;
      const close = raw.indexOf("$$;", open);
      expect(start).toBeGreaterThan(-1);
      expect(close).toBeGreaterThan(open);
      return createHash("md5").update(raw.slice(open, close), "utf8").digest("hex");
    };
    const block = doBlock();
    expect(block).toMatch(
      new RegExp(
        `v_expected_body_md5 := case\\s+when v_fn = v_store then '${md5OfBody("plaid_connection_store_counted")}'\\s+else '${md5OfBody("plaid_connection_account_count_set")}'\\s+end;`
      )
    );
    expect(block).toContain("md5(replace(p.prosrc, chr(13), ''))");
    expect(block).toMatch(/if v_body_md5 is distinct from v_expected_body_md5 then\s+raise exception/);
  });

  it("A12 the DO block compares the whole constraint, the remaining function properties and grant options", () => {
    const block = doBlock();
    expect(block).toMatch(
      /if v_constraint is distinct from\s+'CHECK \(\(\(account_count IS NULL\) OR \(account_count >= 0\)\)\)' then\s+raise exception/
    );
    const loop = block.slice(block.indexOf("foreach v_fn"), block.indexOf("end loop;"));
    expect(loop).toMatch(/p\.proisstrict,\s+p\.pronargdefaults,\s+p\.proretset,/);
    expect(loop).toMatch(/if v_strict then\s+raise exception/);
    expect(loop).toMatch(/if v_defaults <> 0 then\s+raise exception/);
    expect(loop).toMatch(/if v_retset then\s+raise exception/);
    expect(loop).toMatch(
      /if v_owner is distinct from\s+\(select r\.oid from pg_roles r where r\.rolname = current_user\) then\s+raise exception/
    );
    expect(loop).toContain("case when a.is_grantable then ' WITH GRANT OPTION' else '' end");
  });
});
