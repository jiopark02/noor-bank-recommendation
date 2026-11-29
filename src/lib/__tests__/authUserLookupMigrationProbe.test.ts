import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";

/**
 * Source probe of the migration that defines auth_user_lookup_by_email. It
 * cannot run the SQL; it holds the lines whose loss would widen who may call
 * the function, widen what it matches or returns, or empty its closing
 * check. Whether the file is applied, and whether its DO block passed, is
 * live state that only the database can answer.
 *
 * SQL line comments are stripped first, so a sentence in the header cannot
 * stand in for a statement.
 *
 * Mutations and the test each one turns red:
 *   security definer changed to security invoker        -> A1
 *   the set search_path line removed                    -> A2
 *   either lower( removed (case-sensitive match)        -> A3
 *   the deleted_at or is_sso_user condition removed     -> A3
 *   limit 2 removed or lowered to 1 (a second match
 *   would no longer reach the caller's failure branch)  -> A3
 *   a third returned column added                       -> A4
 *   the revoke from anon / authenticated removed        -> A5
 *   the service_role grant removed                      -> A5
 *   one of the DO block's three property checks removed -> A6
 */

const MIGRATION = path.resolve(
  __dirname,
  "../../../supabase/migrations/20261129120000_auth_user_lookup_by_email.sql"
);

const sql = readFileSync(MIGRATION, "utf8")
  .replace(/\r\n/g, "\n")
  .replace(/--[^\n]*/g, "");

function occurrences(needle: string): number {
  return sql.split(needle).length - 1;
}

/** The function body, between its opening and closing dollar quotes. */
function functionBody(): string {
  const start = sql.indexOf("create or replace function public.auth_user_lookup_by_email");
  expect(start).toBeGreaterThan(-1);
  const open = sql.indexOf("as $$", start);
  const close = sql.indexOf("$$;", open + 5);
  expect(open).toBeGreaterThan(start);
  expect(close).toBeGreaterThan(open);
  return sql.slice(open + 5, close);
}

/** The closing DO block. */
function doBlock(): string {
  const start = sql.indexOf("do $$");
  expect(start).toBeGreaterThan(-1);
  return sql.slice(start);
}

describe("auth user lookup migration", () => {
  it("A1 declares the function SECURITY DEFINER and STABLE", () => {
    const definition = sql.slice(0, sql.indexOf("do $$"));
    expect(definition.split("security definer").length - 1).toBe(1);
    expect(sql).not.toContain("security invoker");
    expect(definition).toMatch(/language sql\s+stable\s+security definer/);
  });

  it("A2 pins an empty search_path on the function", () => {
    expect(occurrences("set search_path = ''")).toBe(1);
  });

  it("A3 matches live, non-SSO users by lower-cased address, at most two rows", () => {
    const body = functionBody();
    expect(body.split("lower(").length - 1).toBe(2);
    expect(body).toContain(
      "where pg_catalog.lower(u.email) = pg_catalog.lower(p_email)"
    );
    expect(body).toContain("and u.deleted_at is null");
    expect(body).toContain("and u.is_sso_user = false");
    expect(body).toMatch(/limit 2;\s*$/);
    expect(body).toContain("from auth.users u");
  });

  it("A4 returns the id and whether the address is confirmed, nothing else", () => {
    expect(sql).toContain(
      "returns table (user_id uuid, email_confirmed boolean)"
    );
    expect(functionBody()).toContain(
      "select u.id, u.email_confirmed_at is not null"
    );
  });

  it("A5 revokes EXECUTE from PUBLIC, anon and authenticated and grants it to service_role only", () => {
    expect(sql).toMatch(
      /revoke all on function public\.auth_user_lookup_by_email\(text\)\s+from public, anon, authenticated;/
    );
    expect(sql).toContain(
      "grant execute on function public.auth_user_lookup_by_email(text) to service_role;"
    );
    expect(occurrences("grant execute")).toBe(1);
  });

  it("A6 the DO block checks the three properties the file depends on", () => {
    const block = doBlock();
    // Only this SECURITY DEFINER function names auth.users.
    expect(block).toContain("p.prosrc ~* '\"?\\mauth\"?\\s*\\.\\s*\"?users\\M'");
    expect(block).toContain("and p.oid <> v_fn");
    expect(block).toMatch(/if v_others is not null then\s+raise exception/);
    // Not a trigger.
    expect(block).toContain(
      "if v_rettype = 'trigger'::regtype or v_retset is distinct from true then"
    );
    // EXECUTE held by the owner and service_role only.
    expect(block).toContain("if v_proacl is null then");
    expect(block).toMatch(/if v_extra_grantees is not null then\s+raise exception/);
    expect(block).toContain("has_function_privilege('anon', v_fn, 'EXECUTE')");
    expect(block).toContain("has_function_privilege('authenticated', v_fn, 'EXECUTE')");
    expect(block).toContain("if not has_function_privilege('service_role', v_fn, 'EXECUTE') then");
  });

  it("A7 runs in one transaction with a single closing DO block", () => {
    expect(sql.trimStart().startsWith("begin;")).toBe(true);
    expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    expect(occurrences("do $$")).toBe(1);
  });
});
