import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { CONSENT_ITEMS, LEGAL_VERSIONS } from "@/lib/legalVersions";

/**
 * POST /api/consent, executed. The real route and the real resolveRequestAuth
 * run; faked are the supabase module's predicates, the auth server's getUser,
 * and the service-role client's user_consents table, which records its calls
 * and answers from rows it holds.
 *
 * Mutations and the test each one turns red:
 *   M15 the version comparison removed (any submission inserted)       -> T15
 *   M16 a row's user id or version taken from the body                 -> T16
 *   M17 the read-back removed (200 after an insert it cannot confirm)  -> T17
 *   M26 a stored row's version name compared as well as its hash      -> T27
 */

const BEARER = "sentinel-bearer-token-6c1d";
const USER_ID = "0b9b0d3e-6a1f-4a8e-9a63-2a2f7f0c1d11";
const OTHER_ID = "7d3c3f6e-8b2a-4c1d-9e0f-1a2b3c4d5e6f";

type Row = { user_id: string; item: string; version_name: string; content_sha256: string };

const state = {
  adminConfigured: true,
  upserts: [] as Array<{ rows: Row[]; options: unknown }>,
  stored: [] as Row[],
  upsertError: null as unknown,
  // When false, the insert answers success but stores nothing.
  upsertStores: true,
  readError: null as unknown,
};

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async (token: string) => {
        if (token !== BEARER) return { data: { user: null }, error: null };
        return { data: { user: { id: USER_ID } }, error: null };
      },
    },
    from: () => ({
      select: () => ({
        eq: async () => ({ data: [], error: null }),
      }),
    }),
  }),
  createAdminClient: () => ({
    from: (table: string) => {
      if (table !== "user_consents") throw new Error(`unexpected table ${table}`);
      return {
        upsert: async (rows: Row[], options: unknown) => {
          state.upserts.push({ rows, options });
          if (state.upsertError) return { error: state.upsertError };
          if (state.upsertStores) state.stored.push(...rows);
          return { error: null };
        },
        select: () => ({
          eq: async (_column: string, value: string) => ({
            data: state.readError ? null : state.stored.filter((r) => r.user_id === value),
            error: state.readError,
          }),
        }),
      };
    },
  }),
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => state.adminConfigured,
}));

function currentBody(): Record<string, unknown> {
  return {
    accepted: CONSENT_ITEMS.map((item) => ({
      item,
      version: LEGAL_VERSIONS[item].name,
      sha256: LEGAL_VERSIONS[item].sha256,
    })),
  };
}

async function post(
  body: unknown = currentBody(),
  authorization: string | null = `Bearer ${BEARER}`
): Promise<{ status: number; json: Record<string, unknown>; cache: string | null }> {
  const { POST } = await import("../../app/api/consent/route");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (authorization !== null) headers.authorization = authorization;
  const res = await POST(
    new Request("https://noor.test/api/consent", {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    }) as unknown as NextRequest
  );
  return { status: res.status, json: await res.json(), cache: res.headers.get("cache-control") };
}

const spies: Array<ReturnType<typeof vi.spyOn>> = [];

beforeEach(() => {
  state.adminConfigured = true;
  state.upserts = [];
  state.stored = [];
  state.upsertError = null;
  state.upsertStores = true;
  state.readError = null;
  spies.length = 0;
  for (const method of ["error", "warn", "info", "log"] as const) {
    spies.push(vi.spyOn(console, method).mockImplementation(() => {}));
  }
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
});

describe("POST /api/consent", () => {
  it("records the current versions for the verified user and answers 200", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ success: true });
    expect(res.cache).toBe("private, no-store");
    expect(state.upserts.length).toBe(1);
    expect(state.upserts[0].options).toEqual({
      onConflict: "user_id,item,content_sha256",
      ignoreDuplicates: true,
    });
    // Submitting again is harmless.
    expect((await post()).status).toBe(200);
  });

  it("an unauthenticated request is 401 and writes nothing", async () => {
    for (const header of [null, "Basic abc", "Bearer ", "Bearer wrong-token"]) {
      const res = await post(currentBody(), header);
      expect(res.status, String(header)).toBe(401);
      expect(res.cache).toBe("private, no-store");
    }
    expect(state.upserts).toEqual([]);
  });

  it("without the service-role key: 503 after authentication, nothing written", async () => {
    state.adminConfigured = false;
    const res = await post();
    expect(res.status).toBe(503);
    expect(res.json.code).toBe("ADMIN_UNCONFIGURED");
    expect(state.upserts).toEqual([]);
  });

  it("a body of the wrong shape is 400 and writes nothing", async () => {
    for (const body of [
      "not json",
      "[]",
      {},
      { accepted: "terms" },
      { accepted: [{ item: "terms", version: 1, sha256: "x" }] },
      { accepted: [null] },
    ]) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.json.code).toBe("CONSENT_INVALID");
    }
    expect(state.upserts).toEqual([]);
  });

  it("T15 a submission that is not every item at its current version is 409 and writes nothing", async () => {
    const entries = (currentBody().accepted as Array<Record<string, string>>);
    const variants: unknown[] = [
      { accepted: entries.slice(1) },
      { accepted: entries.concat([entries[0]]) },
      { accepted: [{ ...entries[0], version: "older" }].concat(entries.slice(1)) },
      { accepted: [{ ...entries[0], sha256: "0".repeat(64) }].concat(entries.slice(1)) },
      { accepted: [{ ...entries[0], item: "age" }].concat(entries.slice(1)) },
      { accepted: [] },
    ];
    for (const body of variants) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(res.json).toEqual({
        error:
          "Our Terms of Service or Privacy Policy changed while this page was open. Please reload the page and review them again.",
        code: "CONSENT_VERSION_MISMATCH",
      });
    }
    expect(state.upserts).toEqual([]);
  });

  it("T16 the rows carry the token's user id and the server's versions, never the body's values", async () => {
    const body = {
      ...currentBody(),
      user_id: OTHER_ID,
      userId: OTHER_ID,
    };
    (body.accepted as Array<Record<string, unknown>>).forEach((entry) => {
      entry.user_id = OTHER_ID;
      entry.version_name = "forged";
      entry.content_sha256 = "f".repeat(64);
    });
    expect((await post(body)).status).toBe(200);
    expect(state.upserts[0].rows).toEqual(
      CONSENT_ITEMS.map((item) => ({
        user_id: USER_ID,
        item,
        version_name: LEGAL_VERSIONS[item].name,
        content_sha256: LEGAL_VERSIONS[item].sha256,
      }))
    );
    expect(JSON.stringify(state.upserts)).not.toContain(OTHER_ID);
    expect(JSON.stringify(state.upserts)).not.toContain("forged");
  });

  it("T17 200 only when the rows read back show the current versions", async () => {
    const failed = {
      error: "We couldn't record your acceptance. Please try again.",
      code: "CONSENT_SAVE_FAILED",
    };

    state.upsertStores = false;
    let res = await post();
    expect(res.status).toBe(500);
    expect(res.json).toEqual(failed);

    state.upsertStores = true;
    state.readError = { code: "57014" };
    res = await post();
    expect(res.status).toBe(500);
    expect(res.json).toEqual(failed);

    state.readError = null;
    state.upsertError = { code: "23503" };
    res = await post();
    expect(res.status).toBe(500);
    expect(res.json).toEqual(failed);
  });

  it("T27 a stored row for the current text under another name is left as it is and answers 200", async () => {
    // What the table's key does with such a row: the insert conflicts on
    // (user_id, item, content_sha256) and stores nothing.
    state.stored = CONSENT_ITEMS.map((item) => ({
      user_id: USER_ID,
      item,
      version_name: "earlier-name",
      content_sha256: LEGAL_VERSIONS[item].sha256,
    }));
    state.upsertStores = false;
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ success: true });
    // The submission itself must still name the current version.
    const entries = currentBody().accepted as Array<Record<string, string>>;
    const renamed = await post({ accepted: [{ ...entries[0], version: "earlier-name" }].concat(entries.slice(1)) });
    expect(renamed.status).toBe(409);
  });

  it("the log line names no user and nothing from the body", async () => {
    await post({ ...currentBody(), note: "sentinel-body-value" });
    const lines = spies.flatMap((spy) => spy.mock.calls.map((call) => call.join(" ")));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toMatch(/^\[consent\] outcome=\w+ code=\S+$/);
      expect(line).not.toContain(USER_ID);
      expect(line).not.toContain("sentinel-body-value");
    }
  });
});
