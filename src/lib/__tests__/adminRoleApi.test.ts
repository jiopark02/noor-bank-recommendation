import { createHash } from "crypto";
import { readFileSync } from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { withAcceptedConsent } from "./consentStub";
import { asAdminRole, readOwnAdminRole } from "../adminRole";

/**
 * The administrator's role, executed on the API side: the real requireAdmin
 * and the real GET /api/admin/cron-runs run; faked are the auth server's
 * getUser and the service-role client, whose admin_users row carries the role
 * from state. Also the middleware's role read (readOwnAdminRole) by itself,
 * and the migration that adds the role and admin_role_self(), by its text.
 *
 * Mutations and the test each one turns red:
 *   M12 the cron-runs route's operator check removed                  -> T12
 *   M12 requireAdmin admitting a row with no known role               -> T12
 *   requireAdmin not returning the role it read                       -> T12
 *   readOwnAdminRole taking an error, a timeout or an unknown value
 *   for "none" or for a role                                          -> T15a
 *   a client role other than authenticated left with EXECUTE on
 *   admin_role_self, or a grant option given                         -> T33
 *   the function's empty search_path, SECURITY DEFINER or owner
 *   left out of the file or of its closing check                     -> T33
 *   the opening check moved after the first change                    -> T33
 *   the opening check accepting an existing function that differs in
 *   any compared part of its definition (STRICT, LEAKPROOF and
 *   PARALLEL included), or another function of the same name         -> T33
 *   the closing check dropping the STRICT, LEAKPROOF or PARALLEL test -> T33
 *   the grant option compared as format's "f" instead of "false"     -> T33
 *   the body's md5 constant not matching the body the file writes    -> T33
 */

const BEARER = "sentinel-admin-bearer-2f";
const USER = {
  id: "0b9b0d3e-6a1f-4a8e-9a63-2a2f7f0c1d11",
  email: "admin@example.test",
  email_confirmed_at: "2026-01-01T00:00:00Z",
};

const state = {
  row: { user_id: USER.id, role: "operator" } as Record<string, unknown> | null,
  cronReads: 0,
};

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async (token: string) =>
        token === BEARER
          ? { data: { user: USER }, error: null }
          : { data: { user: null }, error: null },
    },
  }),
  createAdminClient: () => ({
    from: withAcceptedConsent((table) => {
      if (table === "admin_users") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: state.row, error: null }) }),
          }),
        };
      }
      if (table === "cron_runs") {
        state.cronReads += 1;
        return {
          select: () => ({
            order: () => ({ limit: async () => ({ data: [], error: null }) }),
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    }),
  }),
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => true,
}));

function request(url: string): NextRequest {
  return new NextRequest(url, {
    method: "GET",
    headers: { authorization: `Bearer ${BEARER}` },
  });
}

beforeEach(() => {
  state.row = { user_id: USER.id, role: "operator" };
  state.cronReads = 0;
  for (const method of ["error", "warn", "info", "log"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function cronRuns(): Promise<number> {
  const { GET } = await import("../../app/api/admin/cron-runs/route");
  return (await GET(request("https://noor.test/api/admin/cron-runs"))).status;
}

describe("T12 the role decides who reads cron runs", () => {
  it("an operator reads them; an executive, a row with no known role and no row get 403 with no read", async () => {
    expect(await cronRuns()).toBe(200);
    expect(state.cronReads).toBe(1);

    for (const row of [
      { user_id: USER.id, role: "executive" },
      { user_id: USER.id, role: "Operator" },
      { user_id: USER.id, role: null },
      { user_id: USER.id },
      null,
    ]) {
      state.row = row;
      state.cronReads = 0;
      expect(await cronRuns(), JSON.stringify(row)).toBe(403);
      expect(state.cronReads, JSON.stringify(row)).toBe(0);
    }
  });

  it("requireAdmin returns the role it read, and null for a role it does not know", async () => {
    const { requireAdmin } = await import("../apiAuth");
    state.row = { user_id: USER.id, role: "executive" };
    expect(await requireAdmin(request("https://noor.test/api/admin/x"))).toEqual({
      userId: USER.id,
      email: USER.email,
      role: "executive",
    });
    state.row = { user_id: USER.id, role: "admin" };
    expect(await requireAdmin(request("https://noor.test/api/admin/x"))).toBeNull();
  });
});

describe("T15a the middleware's role read", () => {
  it("a role, no role, and every failure kept apart", async () => {
    const answer = (value: { data: unknown; error: unknown }) => async () => value;
    expect(await readOwnAdminRole(answer({ data: "operator", error: null }))).toBe("operator");
    expect(await readOwnAdminRole(answer({ data: "executive", error: null }))).toBe("executive");
    expect(await readOwnAdminRole(answer({ data: null, error: null }))).toBe("none");
    expect(await readOwnAdminRole(answer({ data: null, error: { code: "PGRST202" } }))).toBe("unavailable");
    expect(await readOwnAdminRole(answer({ data: "admin", error: null }))).toBe("unavailable");
    expect(await readOwnAdminRole(answer({ data: ["operator"], error: null }))).toBe("unavailable");
    expect(
      await readOwnAdminRole(async () => {
        throw new Error("boom");
      })
    ).toBe("unavailable");

    vi.useFakeTimers();
    const pending = readOwnAdminRole(() => new Promise(() => {}), 50);
    await vi.advanceTimersByTimeAsync(60);
    expect(await pending).toBe("unavailable");

    expect(asAdminRole("operator")).toBe("operator");
    expect(asAdminRole(" operator")).toBeNull();
  });
});

describe("T33 the role migration and admin_role_self()", () => {
  const BODY_MD5 = "ad578728b871f2c91ea407413c7c9db5";
  const sql =readFileSync(
    path.resolve(__dirname, "../../../supabase/migrations/20261218130000_admin_users_role.sql"),
    "utf8"
  ).replace(/\r\n/g, "\n");
  const code = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  const firstChange = code.indexOf("alter table public.admin_users\n  add column");

  it("checks the state before the first change, and changes nothing there", () => {
    expect(firstChange).toBeGreaterThan(0);
    const opening = code.slice(0, firstChange);
    expect(opening).toContain("raise exception 'public.admin_users.role is not the column this file writes");
    expect(opening).toContain("admin_users_role_check is not the check this file writes");
    expect(opening).toContain("public.admin_role_self() exists and is not the function this file writes");
    expect(opening).not.toMatch(/\b(alter|revoke|grant|drop|create|delete|update|insert)\s/i);
  });

  it("the opening check accepts an existing function only when its whole definition is this file's", () => {
    const opening = code.slice(0, firstChange);
    expect(opening).toContain(
      [
        "  if v_fn is not null and not exists (",
        "    select 1",
        "      from pg_proc p",
        "      join pg_language l on l.oid = p.prolang",
        "     where p.oid = v_fn",
        "       and p.prokind = 'f'",
        "       and p.pronargs = 0",
        "       and p.prorettype = 'text'::regtype",
        "       and not p.proretset",
        "       and l.lanname = 'sql'",
        "       and p.provolatile = 's'",
        "       and not p.proisstrict",
        "       and not p.proleakproof",
        "       and p.proparallel = 'u'",
        "       and p.prosecdef",
        "       and p.proconfig = array['search_path=\"\"']",
        `       and md5(replace(p.prosrc, E'\\r', '')) = '${BODY_MD5}'`,
        "  ) then",
        "    raise exception 'public.admin_role_self() exists and is not the function this file writes';",
      ].join("\n")
    );
    expect(opening).toContain(
      [
        "  if exists (",
        "    select 1 from pg_proc p",
        "     where p.pronamespace = 'public'::regnamespace",
        "       and p.proname = 'admin_role_self'",
        "       and p.oid is distinct from v_fn",
        "  ) then",
      ].join("\n")
    );
  });

  it("the md5 constant is the md5 of the body the file writes, and both blocks check it", () => {
    const start = code.indexOf("as $fn$") + "as $fn$".length;
    const end = code.indexOf("$fn$;", start);
    expect(start).toBeGreaterThan("as $fn$".length);
    const body = code.slice(start, end);
    expect(createHash("md5").update(body).digest("hex")).toBe(BODY_MD5);
    const closing = code.slice(code.lastIndexOf("do $$"));
    expect(closing).toContain("md5(replace(p.prosrc, E'\\r', ''))");
    expect(closing).toContain(`if v_fn_body_md5 is distinct from '${BODY_MD5}' then`);
    expect(closing).toContain("if v_fn_nargs is distinct from 0 or v_fn_retset is distinct from false then");
    expect(closing).toContain("     and p.proname = 'admin_role_self'\n     and p.oid <> v_fn;");
    expect(closing).toContain("if v_fn_others <> 0 then");
  });

  it("the closing block checks that the function is not STRICT, not LEAKPROOF and PARALLEL UNSAFE", () => {
    const closing = code.slice(code.lastIndexOf("do $$"));
    expect(closing).toContain("         p.proisstrict, p.proleakproof, p.proparallel\n");
    expect(closing).toContain("         v_fn_strict, v_fn_leakproof, v_fn_parallel\n");
    expect(closing).toContain(
      "  if v_fn_strict is distinct from false then\n    raise exception 'public.admin_role_self(): STRICT';"
    );
    expect(closing).toContain(
      "  if v_fn_leakproof is distinct from false then\n    raise exception 'public.admin_role_self(): LEAKPROOF';"
    );
    expect(closing).toContain("  if v_fn_parallel is distinct from 'u' then\n");
  });

  it("adds the role with the narrower default and a check of the two roles", () => {
    expect(code).toContain("add column if not exists role text not null default 'executive';");
    expect(code).toContain("check (role in ('operator', 'executive'));");
  });

  it("writes the function as SECURITY DEFINER with an empty search_path, reading the caller's own row", () => {
    expect(code).toContain(
      "create or replace function public.admin_role_self()\nreturns text\nlanguage sql\nstable\nsecurity definer\nset search_path = ''\n"
    );
    expect(code).toContain("   where a.user_id = auth.uid()\n");
    expect(code).toContain("execute format('alter function public.admin_role_self() owner to %I', v_owner);");
  });

  it("revokes from PUBLIC, anon, authenticated and service_role first, then grants EXECUTE to authenticated alone", () => {
    const revoke = code.indexOf(
      "revoke all on function public.admin_role_self() from public, anon, authenticated, service_role;"
    );
    const grant = code.indexOf("grant execute on function public.admin_role_self() to authenticated;");
    expect(revoke).toBeGreaterThan(0);
    expect(grant).toBeGreaterThan(revoke);
    expect(code.match(/\bgrant\s+\w+/gi)).toEqual(["grant execute"]);
    expect(code).not.toMatch(/with grant option/i);
  });

  it("the closing block checks the owner, the settings and the ACL item by item, grant option included", () => {
    const closing = code.slice(code.lastIndexOf("do $$"));
    expect(closing).toContain("if v_fn_owner is distinct from v_table_owner then");
    expect(closing).toContain("if v_fn_secdef is distinct from true then");
    expect(closing).toContain("if v_fn_config is distinct from array['search_path=\"\"'] then");
    expect(closing).toContain("lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a");
    expect(closing).toContain("if v_found is distinct from 'authenticated/EXECUTE/false' then");
    // format('%s') writes a boolean as "f"; only the text cast writes "false".
    expect(closing).not.toMatch(/a\.is_grantable\)/);
    expect(closing.match(/a\.privilege_type, a\.is_grantable::text\)/g)).toHaveLength(2);
    expect(closing).toContain("lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a");
    expect(closing).toContain("raise exception 'public.admin_users: % policies exist; expected none', v_policies;");
  });

  it("the reverse in the header drops the function, the check and the column, and grants nothing", () => {
    const start = sql.indexOf("--   begin;");
    const end = sql.indexOf("--   commit;");
    expect(start).toBeGreaterThan(0);
    const reverse = sql.slice(start, end);
    expect(reverse).toContain("drop function if exists public.admin_role_self();");
    expect(reverse).toContain("drop constraint if exists admin_users_role_check;");
    expect(reverse).toContain("drop column if exists role;");
    expect(reverse).not.toMatch(/\bgrant\b/i);
  });
});
