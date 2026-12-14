import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";

/**
 * Source probe of the migration that creates public.user_consents. It cannot
 * run the SQL; it holds the lines whose loss would open the table to client
 * writes, let anon read it, drop the cascade that removes a user's rows with
 * the user, or drop the checks that roll the file back when the end state is
 * not the expected one. Whether the file is applied, and whether its DO block
 * passed, is live state that only the database can answer.
 *
 * SQL line comments are stripped for every statement check.
 *
 * Mutations and the test each one turns red:
 *   a write privilege granted to anon or authenticated, or SELECT to anon -> UC1
 *   UPDATE or DELETE granted to service_role                              -> UC1
 *   the policy given another command, role or condition                   -> UC2
 *   on delete cascade removed, or the primary key changed                 -> UC3
 *   a statement that writes rows added to the file                        -> UC4
 *   a closing check on privileges, the policy or the keys removed         -> UC5
 */

const MIGRATION = path.resolve(
  __dirname,
  "../../../supabase/migrations/20261215120000_user_consents.sql"
);

const raw = readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
const sql = raw.replace(/--[^\n]*/g, "");
const flat = sql.replace(/\s+/g, " ");

function closingBlock(): string {
  const start = sql.lastIndexOf("do $$");
  expect(start).toBeGreaterThan(-1);
  return sql.slice(start).replace(/\s+/g, " ");
}

describe("user_consents migration", () => {
  it("UC1 grants SELECT to authenticated and SELECT, INSERT to service_role, and nothing else", () => {
    expect(flat).toContain(
      "revoke all on table public.user_consents from public, anon, authenticated, service_role;"
    );
    const grants = flat.match(/\bgrant [^;]*;/gi) || [];
    expect(grants).toEqual([
      "grant select on table public.user_consents to authenticated;",
      "grant select, insert on table public.user_consents to service_role;",
    ]);
  });

  it("UC2 has one policy: SELECT, to authenticated, on the user's own rows", () => {
    expect(flat).toContain("alter table public.user_consents enable row level security;");
    const creates = flat.match(/create policy [^;]*;/gi) || [];
    expect(creates).toEqual([
      "create policy user_consents_select_own on public.user_consents for select to authenticated using (auth.uid() = user_id);",
    ]);
  });

  it("UC3 rows are keyed by user, item and text hash, and go with the user", () => {
    expect(flat).toContain(
      "user_id uuid not null references public.users(id) on delete cascade,"
    );
    expect(flat).toContain(
      "constraint user_consents_pkey primary key (user_id, item, content_sha256),"
    );
    expect(flat).toContain("check (content_sha256 ~ '^[0-9a-f]{64}$')");
    expect(flat).toContain("accepted_at timestamptz not null default now(),");
  });

  it("UC4 writes no row", () => {
    const lower = flat.toLowerCase();
    expect(lower).not.toMatch(/\binsert\s+into\b/);
    expect(lower).not.toMatch(/\bupdate\s+public\./);
    expect(lower).not.toMatch(/\bdelete\s+from\b/);
  });

  it("UC5 the closing DO block checks privileges, the policy and the keys, inside one transaction", () => {
    expect(sql.trimStart().startsWith("begin;")).toBe(true);
    expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    expect(sql).toContain("set local search_path = '';");
    const block = closingBlock();
    expect(block).toContain("'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'");
    expect(block).toContain("v_denied := array_append(v_denied, 'MAINTAIN');");
    expect(block).toContain("foreach v_role in array array['anon', 'authenticated'] loop");
    expect(block).toContain("has_any_column_privilege(v_role, v_table, 'INSERT,UPDATE,REFERENCES')");
    expect(block).toContain("if has_table_privilege('anon', v_table, 'SELECT') then raise exception");
    expect(block).toContain("has_table_privilege('service_role', v_table, 'DELETE')");
    expect(block).toContain("v_expected_qual constant text := '(auth.uid() = user_id)';");
    expect(block).toContain("and p.polroles = array['authenticated'::regrole::oid]");
    expect(block).toContain("if v_policy_count <> 1 or v_matching <> 1 then raise exception");
    expect(block).toContain(
      "if v_pk is distinct from 'PRIMARY KEY (user_id, item, content_sha256)' then"
    );
    expect(block).toContain(
      "if v_fk is distinct from 'FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE' then"
    );
  });
});
