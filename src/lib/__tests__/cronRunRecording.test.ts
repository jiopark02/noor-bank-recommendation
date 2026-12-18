import { readFileSync } from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

/**
 * Every cron run past the cron secret leaves one cron_runs row, executed. The
 * real routes, the real recordCronRun and the real prunes run; faked is the
 * service-role client, which answers rpc by function name and records every
 * insert.
 *
 * Mutations and the test each one turns red:
 *   M31 the prune route's recordCronRun removed                         -> T31
 *   M31 a failed invite prune recorded as anything but failed           -> T31
 *   M31 a failed request-row prune left out of the run's record         -> T31
 *   M32 the record before the memory crons' early return removed        -> T32
 *   M32 a run with the memory switch off recorded as success            -> T32
 *   M32 a run without the model key recorded as anything but failed     -> T32
 *   a record written for a request without the cron secret             -> T31, T32
 *   a write attempted without the service-role key                      -> T32
 *   the job name or the new status left out of the migration's checks   -> T33c
 *   the retention delete removed from the prune route                   -> T34
 *   the prune route's delete left unguarded, so a failure escapes       -> T35
 */

const SECRET = "sentinel-cron-secret-runs-4e";

type Answer = { data: unknown; error: unknown };

const state = {
  adminConfigured: true,
  rpc: {} as Record<string, Answer>,
  inserts: [] as Array<{ table: string; row: Record<string, unknown> }>,
  insertError: null as unknown,
  deletes: [] as Array<{ table: string; column: string; before: string }>,
  deleteError: null as unknown,
};

function fakeClient() {
  return {
    rpc: async (fn: string) =>
      state.rpc[fn] ?? { data: null, error: { code: "PGRST202", message: "missing" } },
    from: (table: string) => ({
      insert: async (row: Record<string, unknown>) => {
        state.inserts.push({ table, row });
        return { error: state.insertError };
      },
      delete: () => ({
        lt: async (column: string, before: string) => {
          state.deletes.push({ table, column, before });
          return { error: state.deleteError, count: 0 };
        },
      }),
    }),
  };
}

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => {
    throw new Error("the cron routes must not build a server client");
  },
  createAdminClient: () => fakeClient(),
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => state.adminConfigured,
}));

const ENV_KEYS = ["CRON_SECRET", "AI_SUPABASE_READ_ENABLED", "OPENROUTER_API_KEY"] as const;
let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv = {};
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  process.env.CRON_SECRET = SECRET;
  delete process.env.AI_SUPABASE_READ_ENABLED;
  delete process.env.OPENROUTER_API_KEY;
  state.adminConfigured = true;
  state.rpc = {};
  state.inserts = [];
  state.insertError = null;
  state.deletes = [];
  state.deleteError = null;
  for (const method of ["error", "warn", "info", "log"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

function request(url: string, authorization: string | null = `Bearer ${SECRET}`): NextRequest {
  const headers: Record<string, string> = {};
  if (authorization !== null) headers.authorization = authorization;
  return new Request(url, { method: "GET", headers }) as unknown as NextRequest;
}

async function prune(authorization?: string | null): Promise<number> {
  const { GET } = await import("../../app/api/cron/prune-household-invites/route");
  const res = await GET(request("https://noor.test/api/cron/prune-household-invites", authorization));
  return res.status;
}

async function memoryCron(
  job: "summarize" | "extract-facts",
  authorization?: string | null
): Promise<{ status: number; json: Record<string, unknown> }> {
  const { GET } =
    job === "summarize"
      ? await import("../../app/api/cron/summarize/route")
      : await import("../../app/api/cron/extract-facts/route");
  const res = await GET(request(`https://noor.test/api/cron/${job}`, authorization));
  return { status: res.status, json: await res.json() };
}

function runs(): Array<Record<string, unknown>> {
  return state.inserts.filter((i) => i.table === "cron_runs").map((i) => i.row);
}

describe("T31 the prune cron records each run", () => {
  it("both prunes ran: success, two items processed, the deleted counts in stats", async () => {
    state.rpc = {
      household_invites_prune_expired: { data: 3, error: null },
      prelogin_request_prune: { data: 7, error: null },
    };
    expect(await prune()).toBe(200);
    expect(runs()).toHaveLength(1);
    expect(runs()[0]).toMatchObject({
      job_name: "prune-household-invites",
      status: "success",
      items_processed: 2,
      items_failed: 0,
      stats: { invitesDeleted: 3, preloginDeleted: 7 },
      error: null,
    });
  });

  it("a failed request-row prune alone: partial, with its code in the error", async () => {
    state.rpc = {
      household_invites_prune_expired: { data: 0, error: null },
      prelogin_request_prune: { data: null, error: { code: "42883", message: "sentinel-text" } },
    };
    expect(await prune()).toBe(200);
    expect(runs()[0]).toMatchObject({
      status: "partial",
      items_processed: 1,
      items_failed: 1,
      stats: { invitesDeleted: 0, preloginDeleted: null },
      error: "prelogin_prune code=42883",
    });
    expect(JSON.stringify(runs()[0])).not.toContain("sentinel-text");
  });

  it("a failed invite prune: failed, with its code in the error, whatever the other prune did", async () => {
    state.rpc = {
      household_invites_prune_expired: { data: null, error: { code: "P0001", message: "sentinel-text" } },
      prelogin_request_prune: { data: 1, error: null },
    };
    expect(await prune()).toBe(500);
    expect(runs()[0]).toMatchObject({
      status: "failed",
      items_processed: 1,
      items_failed: 1,
      stats: { invitesDeleted: null, preloginDeleted: 1 },
      error: "invite_prune code=P0001",
    });
  });

  it("a failed record write changes neither prune nor the answer", async () => {
    state.rpc = {
      household_invites_prune_expired: { data: 2, error: null },
      prelogin_request_prune: { data: 0, error: null },
    };
    state.insertError = { code: "23514", message: "sentinel-check" };
    expect(await prune()).toBe(200);
    expect(runs()).toHaveLength(1);
    expect(vi.mocked(console.error).mock.calls.map((a) => a.join(" "))).toContainEqual(
      "[cron-runs] job=prune-household-invites step=record code=%s 23514"
    );
  });

  it("a request without the cron secret records nothing", async () => {
    expect(await prune(null)).toBe(401);
    expect(await prune("Bearer not-the-secret")).toBe(401);
    expect(runs()).toEqual([]);
  });
});

describe("T32 the memory crons record a run that ends before its work", () => {
  for (const job of ["summarize", "extract-facts"] as const) {
    it(`${job}: the memory switch off is a skipped run, with the reason`, async () => {
      const res = await memoryCron(job);
      expect(res).toEqual({ status: 200, json: { success: true, skipped: "AI memory disabled" } });
      expect(runs()).toHaveLength(1);
      expect(runs()[0]).toMatchObject({
        job_name: job,
        status: "skipped",
        items_processed: 0,
        items_failed: 0,
        stats: { reason: "memory_disabled" },
        error: null,
      });
    });

    it(`${job}: no model key is a failed run, with the reason in the error`, async () => {
      process.env.AI_SUPABASE_READ_ENABLED = "true";
      const res = await memoryCron(job);
      expect(res.status).toBe(503);
      expect(runs()).toHaveLength(1);
      expect(runs()[0]).toMatchObject({
        job_name: job,
        status: "failed",
        stats: { reason: "model_key_missing" },
        error: "config code=model_key_missing",
      });
    });

    it(`${job}: without the service-role key nothing is written, and the answer is the same`, async () => {
      state.adminConfigured = false;
      const res = await memoryCron(job);
      expect(res.status).toBe(200);
      expect(state.inserts).toEqual([]);
      // No write was attempted either: a refused one would log this line.
      const errorLines = vi.mocked(console.error).mock.calls.map((a) => a.join(" "));
      expect(
        errorLines.filter((l) => l.startsWith("[cron-runs]") && l.includes("step=record"))
      ).toEqual([]);
    });

    it(`${job}: a request without the cron secret records nothing`, async () => {
      expect((await memoryCron(job, null)).status).toBe(401);
      expect(runs()).toEqual([]);
    });
  }
});

const PRUNE_OK = {
  household_invites_prune_expired: { data: 2, error: null },
  prelogin_request_prune: { data: 0, error: null },
};

const DAY_MS = 24 * 60 * 60 * 1000;

describe("T34 the retention delete does not depend on the memory crons' settings", () => {
  it("with the memory switch off and no model key, the prune cron deletes rows older than the retention", async () => {
    await memoryCron("summarize");
    await memoryCron("extract-facts");
    expect(runs().map((r) => r.status)).toEqual(["skipped", "skipped"]);
    expect(state.deletes).toEqual([]);

    state.rpc = PRUNE_OK;
    const from = Date.now();
    expect(await prune()).toBe(200);
    const to = Date.now();
    expect(state.deletes).toHaveLength(1);
    expect(state.deletes[0]).toMatchObject({ table: "cron_runs", column: "created_at" });
    const cutoff = Date.parse(state.deletes[0].before);
    expect(cutoff).toBeGreaterThanOrEqual(from - 180 * DAY_MS);
    expect(cutoff).toBeLessThanOrEqual(to - 180 * DAY_MS);
  });

  it("a failed invite prune and a failed record write do not stop the delete", async () => {
    state.rpc = {
      household_invites_prune_expired: { data: null, error: { code: "P0001" } },
      prelogin_request_prune: { data: 0, error: null },
    };
    state.insertError = { code: "23514", message: "sentinel-check" };
    expect(await prune()).toBe(500);
    expect(state.deletes).toHaveLength(1);
  });

  it("a request without the cron secret deletes nothing", async () => {
    expect(await prune(null)).toBe(401);
    expect(state.deletes).toEqual([]);
  });
});

describe("T35 a failed retention delete", () => {
  it("changes neither the answer nor the run's record, and logs the code only", async () => {
    state.rpc = PRUNE_OK;
    state.deleteError = { code: "53300", message: "sentinel-delete-text" };
    expect(await prune()).toBe(200);
    expect(state.deletes).toHaveLength(1);
    expect(runs()).toHaveLength(1);
    expect(runs()[0]).toMatchObject({
      status: "success",
      items_processed: 2,
      items_failed: 0,
      error: null,
    });
    const warnings = vi.mocked(console.warn).mock.calls.map((a) => a.join(" "));
    expect(warnings).toEqual(["[cron-runs] job=prune-household-invites step=cleanup code=%s 53300"]);
  });
});

describe("T33c the migration checks the state first, widens both checks, and closes the table to client roles", () => {
  const sql = readFileSync(
    path.resolve(__dirname, "../../../supabase/migrations/20261218120000_cron_runs_all_jobs.sql"),
    "utf8"
  ).replace(/\r\n/g, "\n");

  const OLD_JOB = "'CHECK ((job_name = ANY (ARRAY[''summarize''::text, ''extract-facts''::text])))'";
  const NEW_JOB =
    "'CHECK ((job_name = ANY (ARRAY[''summarize''::text, ''extract-facts''::text, ''prune-household-invites''::text])))'";
  const OLD_STATUS =
    "'CHECK ((status = ANY (ARRAY[''success''::text, ''partial''::text, ''failed''::text])))'";
  const NEW_STATUS =
    "'CHECK ((status = ANY (ARRAY[''success''::text, ''partial''::text, ''failed''::text, ''skipped''::text])))'";

  // Statements only, comments dropped, so a comment cannot satisfy a check.
  const code = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  const firstDrop = code.indexOf("alter table public.cron_runs drop constraint");
  const precondition = code.slice(0, firstDrop);
  const afterRevoke = code.slice(code.indexOf("revoke all on table public.cron_runs"));

  it("an opening block, before the first change, accepts exactly the old or the new definition of each check", () => {
    expect(firstDrop).toBeGreaterThan(0);
    expect(precondition).toContain(
      `if v_job is null or v_job not in (\n    ${OLD_JOB},\n    ${NEW_JOB}\n  ) then\n    raise exception`
    );
    expect(precondition).toContain(
      `if v_status is null or v_status not in (\n    ${OLD_STATUS},\n    ${NEW_STATUS}\n  ) then\n    raise exception`
    );
    // Nothing changes before it.
    expect(precondition).not.toMatch(/\b(alter|revoke|grant|drop|delete|update|insert)\b/i);
  });

  it("names the new job and the new status in checks of the same names", () => {
    expect(code).toContain(
      "add constraint cron_runs_job_name_check\n  check (job_name in ('summarize', 'extract-facts', 'prune-household-invites'));"
    );
    expect(code).toContain(
      "add constraint cron_runs_status_check\n  check (status in ('success', 'partial', 'failed', 'skipped'));"
    );
  });

  it("revokes every privilege of PUBLIC, anon and authenticated, and grants nothing", () => {
    expect(code).toContain("revoke all on table public.cron_runs from public, anon, authenticated;");
    expect(code).not.toMatch(/\bgrant\s+\w+.*\bon\b/i);
  });

  it("the closing block compares the checks by definition and the ACL item by item, grant option included", () => {
    expect(afterRevoke).toContain(`if v_job is distinct from\n     ${NEW_JOB}`);
    expect(afterRevoke).toContain(`if v_status is distinct from\n     ${NEW_STATUS}`);
    expect(afterRevoke).toContain("lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a");
    expect(afterRevoke).toContain(
      "and (a.grantee = 0\n          or a.grantee = 'anon'::regrole::oid\n          or a.grantee = 'authenticated'::regrole::oid);"
    );
    expect(afterRevoke).toContain(
      "has_any_column_privilege('anon', v_table, 'SELECT,INSERT,UPDATE,REFERENCES')"
    );
    expect(afterRevoke).toContain(
      "has_any_column_privilege('authenticated', v_table, 'SELECT,INSERT,UPDATE,REFERENCES')"
    );
    expect(afterRevoke).toContain(
      "'DELETE', 'INSERT', 'MAINTAIN', 'REFERENCES', 'SELECT', 'TRIGGER', 'TRUNCATE', 'UPDATE'"
    );
    expect(afterRevoke).toContain("and a.grantee = 'service_role'::regrole::oid\n     and not a.is_grantable;");
    expect(afterRevoke).toContain("if v_service is distinct from v_expected then");
    expect(afterRevoke).toContain("and a.grantee = 'service_role'::regrole::oid\n       and a.is_grantable");
  });

  it("the reverse in the header restores the old checks and gives no privilege back", () => {
    const start = sql.indexOf("--   begin;");
    const end = sql.indexOf("--   commit;");
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const reverse = sql.slice(start, end + "--   commit;".length);
    expect(reverse).toContain("--     check (job_name in ('summarize', 'extract-facts'));");
    expect(reverse).toContain("--     check (status in ('success', 'partial', 'failed'));");
    expect(reverse).not.toMatch(/\bgrant\b/i);
    expect(sql).toContain("so none is given back.");
  });
});
