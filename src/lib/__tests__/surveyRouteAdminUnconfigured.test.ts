import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { withAcceptedConsent } from "./consentStub";

/**
 * POST /api/survey when the admin client is not configured, on both paths:
 * the first signup step (no Authorization header) and the signed-in survey (a
 * verified token). The real route runs; the supabase module is faked so that
 * isSupabaseAdminConfigured() answers false while token verification still
 * works, and the admin client counts every time it is built.
 *
 * Mutations that turn this file red:
 *   - either answer back on 500                                -> AU1, AU2
 *   - either answer naming an environment variable again       -> AU1, AU2, AU3
 *   - the code or the sentence changed                         -> AU1, AU2
 *   - the check moved after the admin client or the claim      -> AU1
 */

const SIGNED_IN_ID = "8d3c2b1a-5e4f-4a6b-9c7d-0e1f2a3b4c5d";
const SIGNED_IN_TOKEN = "signed-in-access-token";

const EXPECTED_BODY = {
  success: false,
  code: "ADMIN_UNCONFIGURED",
  message: "Please try again later.",
};

const state = {
  adminClients: 0,
  afterTasks: [] as Array<() => unknown>,
};

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (task: () => unknown) => {
      state.afterTasks.push(task);
    },
  };
});

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async (token: string) =>
        token === SIGNED_IN_TOKEN
          ? { data: { user: { id: SIGNED_IN_ID } }, error: null }
          : { data: { user: null }, error: null },
    },
    from: withAcceptedConsent(),
  }),
  createAdminClient: () => {
    state.adminClients += 1;
    throw new Error("the admin client must not be built without its key");
  },
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => false,
}));

vi.mock("@/lib/email", () => ({
  sendSignupConfirmationEmail: async () => true,
  sendAccountExistsEmail: async () => true,
}));

const ROUTE_PATH = fileURLToPath(new URL("../../app/api/survey/route.ts", import.meta.url));
const ROUTE_SOURCE = readFileSync(ROUTE_PATH, "utf8");

/** Every environment variable the route reads, plus the service-role key. */
function environmentNames(): string[] {
  const names = new Set<string>(["SUPABASE_SERVICE_ROLE_KEY"]);
  const re = /process\.env\.([A-Z][A-Z0-9_]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(ROUTE_SOURCE)) !== null) names.add(m[1]);
  return Array.from(names);
}

async function post(
  body: Record<string, unknown>,
  authorization?: string
): Promise<{ status: number; json: Record<string, unknown> }> {
  const { POST } = await import("../../app/api/survey/route");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (authorization) headers.authorization = authorization;
  const res = await POST(
    new Request("https://noor.test/api/survey", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }) as unknown as NextRequest
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

function expectNoEnvironmentName(json: Record<string, unknown>): void {
  const text = JSON.stringify(json);
  const names = environmentNames();
  expect(names.length).toBeGreaterThan(1);
  for (const name of names) {
    expect(text, name).not.toContain(name);
  }
  expect(String(json.message)).not.toMatch(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/);
}

const spies: Array<ReturnType<typeof vi.spyOn>> = [];

beforeEach(() => {
  state.adminClients = 0;
  state.afterTasks = [];
  delete process.env.SIGNUP_DISABLED;
  spies.length = 0;
  for (const method of ["error", "warn", "info", "log"] as const) {
    spies.push(vi.spyOn(console, method).mockImplementation(() => {}));
  }
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
});

describe("survey route without the admin client", () => {
  it("AU1 the signup step answers 503 ADMIN_UNCONFIGURED, builds no admin client and schedules nothing", async () => {
    const res = await post({ email: "ann@example.com" });
    expect(res.status).toBe(503);
    expect(res.json).toEqual(EXPECTED_BODY);
    expectNoEnvironmentName(res.json);
    expect(state.adminClients).toBe(0);
    expect(state.afterTasks).toEqual([]);
  });

  it("AU2 the signed-in survey answers 503 ADMIN_UNCONFIGURED and builds no admin client", async () => {
    const res = await post(
      { first_name: "Mina", monthly_income: 3000 },
      `Bearer ${SIGNED_IN_TOKEN}`
    );
    expect(res.status).toBe(503);
    expect(res.json).toEqual(EXPECTED_BODY);
    expectNoEnvironmentName(res.json);
    expect(state.adminClients).toBe(0);
  });

  it("AU3 no string literal in the route tells the caller to set an environment variable", () => {
    expect(ROUTE_SOURCE).not.toMatch(/["'`][^"'`\n]*\bSet [A-Z][A-Z0-9]*_[A-Z0-9_]+/);
    expect(ROUTE_SOURCE).not.toContain("Supabase admin is not configured");
  });
});
