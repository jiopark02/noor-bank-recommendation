import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";

/**
 * Source probe of the migration that defines auth_before_user_created, the
 * Before User Created hook function. It cannot run the SQL; it holds the
 * lines whose loss would let another kind of Auth user be created, let a
 * client role call the function, or empty the closing check that calls the
 * function with sample events. Whether the file is applied, whether its DO
 * block passed, and whether the hook is registered are live state that only
 * the project can answer.
 *
 * SQL line comments are stripped for every statement check, so a sentence in
 * the header cannot stand in for a statement. The header is read raw for the
 * order it states, and the whole raw file for the table name it must not
 * contain.
 *
 * Mutations and the test each one turns red:
 *   the refusal branch changed to answer an empty object      -> T1
 *   a third allow condition added (another provider, say)     -> T1
 *   the is_anonymous condition removed                        -> T1
 *   the mark compared as a string, or read from user_metadata -> T1
 *   a sample event's expected answer flipped to allowed       -> T1
 *   EXECUTE granted to anon (or any role but the Auth one)    -> T2
 *   service_role dropped from the revoke                      -> T2
 *   a role check removed from the DO block                    -> T2
 *   the file naming the auth users table, in SQL or comment   -> T3
 *   security invoker changed to security definer              -> T3
 *   the set search_path line removed                          -> T4
 *   the schema USAGE grant, or its DO block check, removed    -> T5
 *   the sample-event loop or its raise removed                -> T6
 *   the refusal message changed in one place only             -> T6
 *   the DO block or the transaction removed                   -> T6
 *   the header's register / unregister order removed          -> T7
 */

const MIGRATION = path.resolve(
  __dirname,
  "../../../supabase/migrations/20261212120000_auth_before_user_created_hook.sql"
);

const raw = readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
const sql = raw.replace(/--[^\n]*/g, "");

const FN = "public.auth_before_user_created(jsonb)";
const REFUSAL_MESSAGE = "'message', 'Signups are not available through this method.'";

function occurrences(needle: string): number {
  return sql.split(needle).length - 1;
}

/** The function body, between its opening and closing dollar quotes. */
function functionBody(): string {
  const start = sql.indexOf("create or replace function public.auth_before_user_created(");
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

describe("auth before user created hook migration", () => {
  it("T1 allows a first Google sign-in and the signup route's marked creation, and refuses everything else", () => {
    const body = functionBody();
    // The one allow condition, whole: not anonymous, and Google or the mark.
    expect(body).toMatch(
      /when event -> 'user' -> 'is_anonymous' is distinct from 'true'::pg_catalog\.jsonb\s+and \(\s+event -> 'user' -> 'app_metadata' ->> 'provider' = 'google'\s+or event -> 'user' -> 'app_metadata' -> 'password_unset' = 'true'::pg_catalog\.jsonb\s+\)\s+then '\{\}'::pg_catalog\.jsonb\s+else /
    );
    expect(body.split(" when ").length - 1).toBe(1);
    expect(body.split(" or ").length - 1).toBe(1);
    expect(body).not.toContain("user_metadata");
    // The empty object is the allow answer only; the other branch is the refusal.
    expect(body.split("'{}'").length - 1).toBe(1);
    const refusal = body.slice(body.indexOf("else "));
    expect(refusal).toContain("'error', pg_catalog.jsonb_build_object(");
    expect(refusal).toContain("'http_code', 403,");
    expect(refusal).toContain(REFUSAL_MESSAGE);
    expect(refusal).not.toContain("'{}'");

    // The DO block's sample events: exactly the two allowed kinds expect allowed.
    const block = doBlock();
    expect(block.match(/,\s*true\)/g)?.length).toBe(2);
    expect(block).toMatch(
      /\('first google sign-in',\s*'\{"user":\{"is_anonymous":false,"app_metadata":\{"provider":"google","providers":\["google"\]\}\}\}'::jsonb,\s*true\)/
    );
    expect(block).toMatch(
      /\('signup route creation',\s*'\{"user":\{"app_metadata":\{"provider":"email","providers":\["email"\],"password_unset":true\}\}\}'::jsonb,\s*true\)/
    );
    for (const label of [
      "email signup through the browser key",
      "mark as a string",
      "mark in user_metadata",
      "anonymous sign-in",
      "anonymous with the google provider",
      "anonymous with the mark",
      "another provider",
      "provider in another case",
      "sql null",
    ]) {
      expect(block).toMatch(new RegExp(`\\('${label}',[^)]*false\\)`));
    }
  });

  it("T2 revokes EXECUTE from PUBLIC and the client and server roles, and grants it to supabase_auth_admin only", () => {
    expect(sql).toMatch(
      /revoke all on function public\.auth_before_user_created\(jsonb\)\s+from public, anon, authenticated, service_role;/
    );
    expect(sql).toContain(`grant execute on function ${FN} to supabase_auth_admin;`);
    expect(occurrences("grant execute")).toBe(1);
    expect(occurrences("grant ")).toBe(2);

    const block = doBlock();
    expect(block).toContain("if v_proacl is null then");
    expect(block).toContain("and coalesce(r.rolname, '') <> 'supabase_auth_admin';");
    expect(block).toMatch(/if v_extra_grantees is not null then\s+raise exception/);
    expect(block).toContain("has_function_privilege('anon', v_fn, 'EXECUTE')");
    expect(block).toContain("has_function_privilege('authenticated', v_fn, 'EXECUTE')");
    expect(block).toContain("has_function_privilege('service_role', v_fn, 'EXECUTE')");
    expect(block).toContain(
      "if not has_function_privilege('supabase_auth_admin', v_fn, 'EXECUTE') then"
    );
  });

  it("T3 never names the auth users table and is not SECURITY DEFINER, so the lookup file's closing check keeps holding", () => {
    expect(raw).not.toMatch(/\bauth"?\s*\.\s*"?users\b/i);
    expect(occurrences("security invoker")).toBe(1);
    expect(sql.toLowerCase()).not.toContain("security definer");
    const block = doBlock();
    expect(block).toContain("if v_prosecdef is distinct from false then");
    expect(block).toContain("if v_src ~* '\"?\\mauth\"?\\s*\\.\\s*\"?users\\M' then");
  });

  it("T4 pins an empty search_path and returns one jsonb value", () => {
    expect(occurrences("set search_path = ''")).toBe(1);
    expect(sql).toContain(
      "create or replace function public.auth_before_user_created(event jsonb)\nreturns jsonb\nlanguage sql\nstable\nsecurity invoker\nset search_path = ''"
    );
    const block = doBlock();
    expect(block).toContain(`'search_path=""' = any(v_proconfig)`);
    expect(block).toContain(
      "if v_rettype <> 'jsonb'::regtype or v_retset is distinct from false then"
    );
  });

  it("T5 grants the Auth server's role USAGE on schema public, and the DO block checks it", () => {
    expect(sql).toContain("grant usage on schema public to supabase_auth_admin;");
    expect(doBlock()).toContain(
      "if not has_schema_privilege('supabase_auth_admin', 'public', 'USAGE') then"
    );
  });

  it("T6 runs in one transaction whose DO block calls the function and fails on any unexpected answer", () => {
    expect(sql.trimStart().startsWith("begin;")).toBe(true);
    expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    expect(occurrences("do $$")).toBe(1);
    const block = doBlock();
    expect(block).toContain(`v_fn regprocedure := '${FN}'::regprocedure;`);
    expect(block).toContain("v_answer := public.auth_before_user_created(v_case.event);");
    expect(block).toMatch(
      /if v_answer is distinct from '\{\}'::jsonb then\s+raise exception/
    );
    expect(block).toMatch(/elsif v_answer is distinct from v_refusal then\s+raise exception/);
    // The refusal the DO block expects is the one the function answers.
    expect(block).toContain("'http_code', 403,");
    expect(occurrences(REFUSAL_MESSAGE)).toBe(2);
  });

  it("T7 the header states that the hook is registered after this file and unregistered before the drop", () => {
    const header = raw.slice(0, raw.indexOf("begin;"));
    expect(header).toMatch(/this file is applied before the hook\s*\n--\s*is registered/);
    expect(header).toMatch(/the hook is unregistered before the function is\s*\n--\s*dropped/);
    expect(header).toContain("drop function if exists public.auth_before_user_created(jsonb);");
  });
});
