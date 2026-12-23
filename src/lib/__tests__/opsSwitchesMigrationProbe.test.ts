import { createHash } from "crypto";
import { readFileSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { OPS_SWITCH_KEYS } from "../opsSwitches";

/**
 * Source probe of the operating switches migration. It cannot run the SQL; it
 * holds the properties the file is written to have, so an edit that loosens
 * one turns it red, and the application's list of keys stays the file's.
 *
 * Mutations and the test each one turns red:
 *   a table without row level security, or with a policy               -> tables
 *   a privilege kept for PUBLIC, anon or authenticated on a table      -> tables
 *   UPDATE or DELETE left to service_role on the press record          -> tables
 *   a function not revoked from PUBLIC, anon and authenticated first   -> functions
 *   EXECUTE of the press function given to anyone but service_role     -> functions
 *   EXECUTE of the stopped-state function given to PUBLIC              -> functions
 *   a definer function without an empty search_path                    -> functions
 *   the body's md5 constant not matching the body the file writes      -> bodies
 *   a key in the file's lists that the application does not have       -> keys
 *   a foreign key on the press record                                  -> tables
 */

const MIGRATION = path.join(
  __dirname,
  "../../../supabase/migrations/20261218140000_ops_switches.sql"
);
const raw = readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
// The statements, without comments, for the checks that read code.
const code = raw
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");

// Everything before the closing check, so its own text does not satisfy a rule.
const closingAt = code.lastIndexOf("do $$\ndeclare\n  v_switches regclass");
const statements = code.slice(0, closingAt);

function flat(text: string): string {
  return text.replace(/\s+/g, " ");
}

describe("the tables", () => {
  it("tables: row level security on, no policy, no foreign key", () => {
    expect(statements).toContain("alter table public.ops_switches enable row level security;");
    expect(statements).toContain("alter table public.ops_switch_events enable row level security;");
    expect(code).not.toMatch(/create\s+policy/i);
    expect(statements).not.toMatch(/\breferences\b/i);
  });

  it("tables: every privilege is revoked from PUBLIC, anon, authenticated and service_role first", () => {
    for (const table of ["ops_switches", "ops_switch_events"]) {
      const revoke = `revoke all on table public.${table} from public, anon, authenticated, service_role;`;
      const grant = statements.indexOf(`grant `, statements.indexOf(revoke));
      expect(statements.indexOf(revoke), table).toBeGreaterThan(-1);
      expect(grant, table).toBeGreaterThan(statements.indexOf(revoke));
    }
  });

  it("tables: service_role holds SELECT and UPDATE on the switches, and only SELECT and INSERT on the record", () => {
    const grants = statements.match(/grant [a-z, ]+ on table [^;]+;/g) ?? [];
    expect(grants.map(flat)).toEqual([
      "grant select, update on table public.ops_switches to service_role;",
      "grant select, insert on table public.ops_switch_events to service_role;",
    ]);
  });
});

describe("the functions", () => {
  it("functions: each is revoked from PUBLIC, anon and authenticated before its grant", () => {
    const set = "public.ops_switch_set(text, boolean, text, uuid, text)";
    const app = "public.ops_app_stopped()";
    for (const fn of [set, app]) {
      const revoke = flat(statements).indexOf(`revoke all on function ${fn} from public, anon, authenticated, service_role;`);
      expect(revoke, fn).toBeGreaterThan(-1);
    }
    const grants = (flat(statements).match(/grant execute on function [^;]+;/g) ?? []);
    expect(grants).toEqual([
      `grant execute on function ${set} to service_role;`,
      `grant execute on function ${app} to anon, authenticated;`,
    ]);
  });

  it("functions: both have an empty search_path; the press function is INVOKER, the state function DEFINER", () => {
    const set = statements.slice(
      statements.indexOf("create or replace function public.ops_switch_set"),
      statements.indexOf("create or replace function public.ops_app_stopped")
    );
    const app = statements.slice(
      statements.indexOf("create or replace function public.ops_app_stopped"),
      statements.indexOf("-- The definer function is owned")
    );
    expect(set).toContain("security invoker");
    expect(set).toContain("set search_path = ''");
    expect(app).toContain("security definer");
    expect(app).toContain("set search_path = ''");
    expect(app).not.toMatch(/\(\s*p_/);
  });
});

describe("the bodies", () => {
  it("bodies: each function's md5 constant is the md5 of the body the file writes", () => {
    const bodies: string[] = [];
    const re = /as \$fn\$([\s\S]*?)\$fn\$/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw)) !== null) bodies.push(m[1]);
    expect(bodies).toHaveLength(2);
    const md5 = (s: string) => createHash("md5").update(s, "utf8").digest("hex");
    const closing = raw.slice(raw.lastIndexOf("do $$\ndeclare\n  v_switches regclass"));
    for (const body of bodies) {
      expect(closing, md5(body)).toContain(`'${md5(body)}'`);
    }
    expect(closing).not.toContain("__SET_MD5__");
    expect(closing).not.toContain("__APP_MD5__");
  });
});

describe("the keys", () => {
  it("keys: the file's lists of keys are the application's keys", () => {
    const expected = [...OPS_SWITCH_KEYS].sort();
    const lists: string[] = [];
    const check = /check \(\s*(?:switch_)?key in \(([^)]*)\)/g;
    let m: RegExpExecArray | null;
    while ((m = check.exec(statements)) !== null) lists.push(m[1]);
    const guard = /p_key not in \(([^)]*)\)/.exec(statements);
    if (guard) lists.push(guard[1]);
    const seed = /insert into public\.ops_switches \(key\) values([^;]*?)on conflict/.exec(statements);
    if (seed) lists.push(seed[1]);
    expect(lists).toHaveLength(4);
    for (const list of lists) {
      const keys = (list.match(/'([a-z_]+)'/g) ?? []).map((q) => q.slice(1, -1)).sort();
      expect(keys).toEqual(expected);
    }
  });
});
