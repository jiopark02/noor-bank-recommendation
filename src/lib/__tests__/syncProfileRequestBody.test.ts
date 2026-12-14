import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { buildCallbackSyncBody, syncProfileName } from "../syncProfileRequestBody";
import { sanitizeNameField } from "../validation";
import { DEFAULT_FIRST_NAME } from "../defaultFirstName";

/**
 * The body /auth/callback sends to POST /api/auth/sync-profile, built by
 * buildCallbackSyncBody and posted to the real route with the real profile
 * decision; only the supabase module is faked. The route's byte limit is read
 * from its source, so a lower limit is checked here as well.
 *
 * Mutations that turn this file red:
 *   - the names sent as they are (no cut)                    -> N1, N2
 *   - the cut given its own length, shorter or longer        -> N1, N5
 *   - the trim removed                                       -> N2
 *   - the names cut in a way that changes a short name       -> N3
 *   - a non-string name sent as it is                        -> N4
 *   - the callback building its body without the builder    -> N6
 */

const USER_ID = "4f7c1e2a-0b9d-4c55-9a6e-2d1f0c3b8e71";
const EMAIL = "member@example.test";

const ROUTE_SOURCE = readFileSync(
  fileURLToPath(new URL("../../app/api/auth/sync-profile/route.ts", import.meta.url)),
  "utf8"
);
const CALLBACK_SOURCE = readFileSync(
  fileURLToPath(new URL("../../app/auth/callback/page.tsx", import.meta.url)),
  "utf8"
);
const BUILDER_SOURCE = readFileSync(
  fileURLToPath(new URL("../syncProfileRequestBody.ts", import.meta.url)),
  "utf8"
);
const PROFILE_SYNC_SOURCE = readFileSync(
  fileURLToPath(new URL("../profileSync.ts", import.meta.url)),
  "utf8"
);

function routeByteLimit(): number {
  const m = ROUTE_SOURCE.match(/const SYNC_PROFILE_MAX_BODY_BYTES = (\d+);/);
  expect(m, "the route's byte limit must be declared").not.toBeNull();
  return Number((m as RegExpMatchArray)[1]);
}

const state = {
  upserts: [] as Array<Record<string, unknown>>,
};

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({
        data: { user: { id: USER_ID, email: EMAIL, user_metadata: {} } },
        error: null,
      }),
    },
  }),
  createAdminClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
        }),
      }),
      upsert: async (payload: Record<string, unknown>) => {
        state.upserts.push(payload);
        return { error: null };
      },
    }),
    rpc: async () => ({ data: "household-1", error: null }),
  }),
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => true,
}));

async function postText(text: string): Promise<{ status: number; json: unknown }> {
  const { POST } = await import("../../app/api/auth/sync-profile/route");
  const request = new NextRequest("http://localhost/api/auth/sync-profile", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer test-access-token",
    },
    body: text,
  });
  const response = await POST(request);
  return { status: response.status, json: await response.json() };
}

function bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

beforeEach(() => {
  state.upserts = [];
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the callback's sync-profile body", () => {
  it("N1 very long multibyte names fit the route's limit and are stored exactly as sent", async () => {
    // Korean and emoji (the cut splits a surrogate pair), and lone
    // surrogates, which JSON writes as six-byte escapes: the costliest
    // characters per UTF-16 unit.
    const longFirst = "김" + "😀".repeat(5000);
    const longLast = "\uD800".repeat(20000) + "Lee";
    const raw = JSON.stringify({ id: USER_ID, first_name: longFirst, last_name: longLast });
    expect(bytes(raw)).toBeGreaterThan(routeByteLimit());

    const body = buildCallbackSyncBody(USER_ID, longFirst, longLast);
    const text = JSON.stringify(body);
    expect(bytes(text)).toBeLessThanOrEqual(routeByteLimit());
    expect(body.first_name).toBe(sanitizeNameField(longFirst));
    expect(body.last_name).toBe(sanitizeNameField(longLast));
    expect(body.first_name.length).toBe(sanitizeNameField(longFirst).length);

    const res = await postText(text);
    expect(res.status).toBe(200);
    expect(state.upserts).toHaveLength(1);
    expect(state.upserts[0].first_name).toBe(body.first_name);
    expect(state.upserts[0].last_name).toBe(body.last_name);
    expect(res.json).toMatchObject({
      success: true,
      first_name: body.first_name,
      last_name: body.last_name,
    });
  });

  it("N2 a cut that ends on a space is sent without it, and the server stores that value", async () => {
    const name = "a".repeat(sanitizeNameField("x".repeat(100000)).length - 1) + " bcd";
    expect(sanitizeNameField(name).endsWith(" ")).toBe(true);

    const body = buildCallbackSyncBody(USER_ID, name, "Park");
    expect(body.first_name).toBe(sanitizeNameField(name).trim());
    expect(body.first_name.endsWith(" ")).toBe(false);
    expect(sanitizeNameField(body.first_name)).toBe(body.first_name);

    const res = await postText(JSON.stringify(body));
    expect(res.status).toBe(200);
    expect(state.upserts[0].first_name).toBe(body.first_name);
  });

  it("N3 short names are sent unchanged", async () => {
    for (const [first, last] of [
      ["Mina", "Park"],
      ["José", "García"],
      ["성원", "김"],
    ]) {
      state.upserts = [];
      const body = buildCallbackSyncBody(USER_ID, first, last);
      expect(body).toEqual({ id: USER_ID, first_name: first, last_name: last });
      const res = await postText(JSON.stringify(body));
      expect(res.status).toBe(200);
      expect(state.upserts[0].first_name).toBe(first);
      expect(state.upserts[0].last_name).toBe(last);
    }
  });

  it("N4 a name that is not a string is sent as an empty string", async () => {
    const big = { nested: "x".repeat(10000) };
    const body = buildCallbackSyncBody(USER_ID, big, ["y".repeat(10000)]);
    expect(body).toEqual({ id: USER_ID, first_name: "", last_name: "" });
    const res = await postText(JSON.stringify(body));
    expect(res.status).toBe(200);
    expect(state.upserts[0].first_name).toBe(DEFAULT_FIRST_NAME);
    expect(state.upserts[0].last_name).toBeNull();
  });

  it("N5 the cut and the server's name cleanup come from the one sanitizeNameField", async () => {
    // Static: both modules import it from the same place, and the builder
    // carries no length of its own.
    expect(BUILDER_SOURCE).toContain('import { sanitizeNameField } from "./validation";');
    expect(PROFILE_SYNC_SOURCE).toContain('import { sanitizeNameField } from "./validation";');
    const builderCode = BUILDER_SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(builderCode).not.toMatch(/\d/);

    // Executed: with sanitizeNameField replaced, the builder and the server
    // both follow the replacement.
    vi.resetModules();
    vi.doMock("../validation", async (importOriginal) => {
      const actual = await importOriginal<typeof import("../validation")>();
      return {
        ...actual,
        sanitizeNameField: (value: unknown) =>
          typeof value === "string" ? value.slice(0, 7) : "",
      };
    });
    try {
      const builder = await import("../syncProfileRequestBody");
      const { syncProfileForUser } = await import("../profileSync");
      const name = "abcdefghijklmnop";
      const sent = builder.buildCallbackSyncBody(USER_ID, name, name);
      expect(sent.first_name).toBe("abcdefg");
      const stored: Array<Record<string, unknown>> = [];
      await syncProfileForUser(
        { id: USER_ID, email: EMAIL, userMetadata: null },
        sent,
        {
          isAdminConfigured: () => true,
          findExisting: async () => ({ row: null, error: null }),
          upsertProfile: async (payload) => {
            stored.push(payload);
            return { error: null };
          },
          ensureHousehold: async () => ({ ok: true }),
          now: () => "2026-01-01T00:00:00.000Z",
          log: () => undefined,
        }
      );
      expect(stored[0].first_name).toBe(sent.first_name);
      expect(stored[0].last_name).toBe(sent.last_name);
    } finally {
      vi.doUnmock("../validation");
      vi.resetModules();
    }
    expect(syncProfileName("abcdefghijklmnop")).toBe("abcdefghijklmnop");
  });

  it("N6 the callback builds its sync body with buildCallbackSyncBody", () => {
    const flat = CALLBACK_SOURCE.replace(/\s+/g, " ");
    expect(flat).toContain(
      'fetch("/api/auth/sync-profile", { method: "POST", signal: syncAbort.signal,'
    );
    expect(flat).toContain(
      "body: JSON.stringify( buildCallbackSyncBody(user.id, profile.firstName, profile.lastName) ),"
    );
    expect(flat).toContain(
      'import { buildCallbackSyncBody } from "@/lib/syncProfileRequestBody";'
    );
    expect(CALLBACK_SOURCE).not.toMatch(/first_name: profile\./);
    expect(CALLBACK_SOURCE.match(/fetch\("\/api\/auth\/sync-profile"/g)).toHaveLength(1);
  });
});
