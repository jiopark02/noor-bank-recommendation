import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";

/**
 * Source probe of the migration that adds residence_state to public.users. It
 * cannot run the SQL; it holds the lines whose loss would make the column
 * required, change the access the table already has, or drop the checks that
 * roll the file back when that access is not what the file expects. Whether
 * the file is applied, and whether its DO block passed, is live state that
 * only the database can answer.
 *
 * SQL line comments are stripped for every statement check.
 *
 * Mutations and the test each one turns red:
 *   the column made not null, given a default, or given another type -> U1
 *   a grant, revoke or policy statement added to the file             -> U3
 *   a closing check on write privileges, the column ACL, the policy
 *   or service_role's read removed                                    -> U4
 *
 * That the pattern of the check is the application's pattern is held in
 * depositAccounts.test.ts (U2), next to the module that defines it.
 */

const MIGRATION = path.resolve(
  __dirname,
  "../../../supabase/migrations/20261209130000_users_residence_state.sql"
);

const raw = readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
const sql = raw.replace(/--[^\n]*/g, "");

function doBlock(): string {
  const start = sql.indexOf("do $$");
  expect(start).toBeGreaterThan(-1);
  return sql.slice(start);
}

describe("users residence_state migration", () => {
  it("U1 adds one nullable text column with no default, and the DO block checks that it is one", () => {
    expect(sql).toContain("alter table public.users add column if not exists residence_state text;");
    expect(sql).not.toMatch(/residence_state text\s+(not null|default)/i);
    expect(sql.split("add column").length - 1).toBe(1);
    const block = doBlock();
    expect(block).toMatch(
      /if v_type <> 'text' or v_not_null or v_has_default then\s+raise exception/
    );
    expect(block).toContain("a.atthasdef");
  });

  it("U3 changes no privilege and no policy on the table", () => {
    const lower = sql.toLowerCase();
    expect(lower).not.toMatch(/\bgrant\s/);
    expect(lower).not.toMatch(/\brevoke\s/);
    expect(lower).not.toMatch(/\b(create|drop|alter)\s+policy\b/);
    expect(lower).not.toMatch(/\b(enable|disable|force|no force)\s+row level security\b/);
    expect(lower).not.toMatch(/\binsert\s+into\b/);
    expect(lower).not.toMatch(/\bupdate\s+public\./);
    expect(lower).not.toMatch(/\bdelete\s+from\b/);
  });

  it("U4 the DO block checks the write privileges, the column ACL, the one policy and service_role's read", () => {
    expect(sql.trimStart().startsWith("begin;")).toBe(true);
    expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    expect(sql).toContain("set local search_path = '';");
    expect(sql.split("do $$").length - 1).toBe(1);
    const block = doBlock();
    expect(block).toContain("'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'");
    expect(block).toContain("v_denied := array_append(v_denied, 'MAINTAIN');");
    expect(block).toContain("foreach v_role in array array['anon', 'authenticated'] loop");
    expect(block).toContain("has_table_privilege(v_role, v_users, p.privilege)");
    expect(block).toContain("has_any_column_privilege(v_role, v_users, 'INSERT,UPDATE,REFERENCES')");
    expect(block).toContain(
      "x.grantee in (0::oid, 'anon'::regrole::oid, 'authenticated'::regrole::oid)"
    );
    expect(block).toContain("v_expected_qual constant text := '(auth.uid() = id)';");
    expect(block).toContain("and p.polwithcheck is null");
    expect(block).toMatch(/if v_policy_count <> 1 or v_matching <> 1 then\s+raise exception/);
    expect(block).toContain("has_table_privilege('service_role', v_users, 'SELECT')");
    // The check is compared by its definition, validated, not found by name only.
    expect(block).toMatch(
      /select pg_get_constraintdef\(k\.oid\) into v_check_def\s+from pg_constraint k\s+where k\.conrelid = v_users\s+and k\.contype = 'c'\s+and k\.conname = 'users_residence_state_format'\s+and k\.convalidated;/
    );
    expect(block).toMatch(/if v_check_def is distinct from v_check_expected then\s+raise exception/);
  });
});
