import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { acceptedConsentRows } from "./consentStub";
import { codeBySourceFile, expectAllowlistHolds } from "./sourceProbe";

/**
 * The API's acceptance check: a signed-in request is refused unless the user
 * has accepted the current version of every legal document, except on the
 * routes that pass `consent: "exempt"`.
 *
 * Executed: the real resolveRequestAuth, requireAdmin, authRefusalResponse
 * and consentRefusal, and the real routes that write their own refusal.
 * Faked: the supabase module. The server client verifies one token and
 * answers user_consents from state; the admin client counts every time it is
 * built and, unless a test allows it, throws, so "nothing was written" is
 * observed.
 *
 * Source probes: which files pass the exemption, and where a token can be
 * verified at all.
 *
 * Mutations and the test each one turns red:
 *   M5  resolveRequestAuth skipping the check when no option is given      -> T5
 *   M6  the exemption ignored (the check made anyway)                      -> T6
 *   M7  another file passing consent: "exempt", or a listed file dropping it -> T7
 *   M8  a missing acceptance answered 401, or an unreadable one 403        -> T8
 *   M9  householdGate's consent branch removed                             -> T9
 *   M10 the safety-floor route's consent branch removed                    -> T10
 *   M11 the set-password route's consent branch removed                    -> T11
 *   M12 the clear-password-marker route's consent branch removed           -> T12
 *   M13 requireAdmin's acceptance read removed                             -> T13
 *   M14 the survey route passing consent: "exempt"                         -> T14
 *   M21 the survey route answering a request with no header 401 or 403     -> T21
 *   M28 the line for an unreadable acceptance removed from householdGate,
 *       the safety-floor, set-password, clear-password-marker or survey
 *       route, or requireAdmin; or one logged for a missing acceptance     -> T28
 *   a token verified anywhere but resolveRequestAuth, requireAdmin and the
 *   page middleware (an added .auth.getUser( call, getClaims, a JWT
 *   library)                                                               -> TD1, TD2
 *   a file outside apiAuth.ts calling getAuthenticatedUserFromRequest or
 *   getAuthenticatedUserIdFromRequest                                      -> TD3
 */

const BEARER = "sentinel-bearer-token-a71c";
const USER = {
  id: "0b9b0d3e-6a1f-4a8e-9a63-2a2f7f0c1d11",
  email: "sentinel.person@example.test",
  email_confirmed_at: "2026-01-01T00:00:00Z",
};

const state = {
  consentRows: [] as unknown[],
  consentError: null as unknown,
  consentReads: 0,
  getUserCalls: 0,
  adminClients: 0,
  /** When true, the admin client answers user_consents and admin_users. */
  adminUsable: false,
  adminMember: true,
};

function consentTable() {
  return {
    select: () => ({
      eq: async () => {
        state.consentReads += 1;
        return state.consentError
          ? { data: null, error: state.consentError }
          : { data: state.consentRows, error: null };
      },
    }),
  };
}

vi.mock("@/lib/supabase", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async (token: string) => {
        state.getUserCalls += 1;
        return token === BEARER
          ? { data: { user: USER }, error: null }
          : { data: { user: null }, error: null };
      },
    },
    from: (table: string) => {
      if (table === "user_consents") return consentTable();
      throw new Error(`the server client must not read ${table} here`);
    },
  }),
  createAdminClient: () => {
    state.adminClients += 1;
    if (!state.adminUsable) throw new Error("nothing may be written in this test");
    return {
      from: (table: string) => {
        if (table === "user_consents") return consentTable();
        if (table === "admin_users") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: state.adminMember ? { user_id: USER.id, role: "operator" } : null,
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(`unexpected table ${table}`);
      },
    };
  },
  isSupabaseConfigured: () => true,
  isSupabaseAdminConfigured: () => true,
}));

vi.mock("@/lib/email", () => ({
  sendSignupConfirmationEmail: async () => true,
  sendAccountExistsEmail: async () => true,
}));

function request(
  url: string,
  method: string,
  authorization: string | null = `Bearer ${BEARER}`,
  body: unknown = {}
): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (authorization !== null) headers.authorization = authorization;
  return new Request(url, {
    method,
    headers,
    body: method === "GET" ? undefined : JSON.stringify(body),
  }) as unknown as NextRequest;
}

const CONSENT_REQUIRED_BODY = {
  error: "Please accept the Terms of Service and Privacy Policy to continue.",
  code: "CONSENT_REQUIRED",
};

const spies: Array<ReturnType<typeof vi.spyOn>> = [];
const savedSignupDisabled = process.env.SIGNUP_DISABLED;

beforeEach(() => {
  state.consentRows = [];
  state.consentError = null;
  state.consentReads = 0;
  state.getUserCalls = 0;
  state.adminClients = 0;
  state.adminUsable = false;
  state.adminMember = true;
  spies.length = 0;
  for (const method of ["error", "warn", "info", "log"] as const) {
    spies.push(vi.spyOn(console, method).mockImplementation(() => {}));
  }
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  if (savedSignupDisabled === undefined) delete process.env.SIGNUP_DISABLED;
  else process.env.SIGNUP_DISABLED = savedSignupDisabled;
});

describe("resolveRequestAuth checks the acceptance", () => {
  it("T5 without an option it refuses a missing or unreadable acceptance, and passes a current one", async () => {
    const { resolveRequestAuth } = await import("../apiAuth");
    const req = () => request("https://noor.test/api/x", "POST");

    expect(await resolveRequestAuth(req())).toEqual({ ok: false, cause: "consent_missing" });

    state.consentError = { code: "42P01" };
    expect(await resolveRequestAuth(req())).toEqual({ ok: false, cause: "consent_unavailable" });

    state.consentError = null;
    state.consentRows = acceptedConsentRows();
    const ok = await resolveRequestAuth(req());
    expect(ok.ok).toBe(true);
    expect(state.consentReads).toBe(3);
  });

  it("T6 with consent: \"exempt\" the acceptance is not read", async () => {
    const { resolveRequestAuth } = await import("../apiAuth");
    const result = await resolveRequestAuth(request("https://noor.test/api/x", "POST"), {
      consent: "exempt",
    });
    expect(result.ok).toBe(true);
    expect(state.consentReads).toBe(0);
  });
});

describe("the files that pass the exemption", () => {
  it("T7 exactly these files pass consent: \"exempt\"", () => {
    expectAllowlistHolds(codeBySourceFile(), {
      name: 'consent: "exempt"',
      pattern: /consent:\s*"exempt"/,
      allowed: {
        "app/api/consent/route.ts": "records the acceptance",
        "app/api/auth/sync-profile/route.ts":
          "every sign-in writes the users row the acceptance record needs",
        "app/api/account/delete/route.ts": "a user who does not accept can delete the account",
        "app/api/account/export/route.ts": "a user who does not accept can have their data",
        "app/api/account/sessions/sign-out-others/route.ts": "signing out is always open",
        "lib/accountReauthRoute.ts":
          "the reauthentication that account deletion and export require",
        "lib/apiAuth.ts": "defines the option and checks it",
      },
    });
  });
});

describe("the refusal", () => {
  it("T8 a missing acceptance is 403 CONSENT_REQUIRED, an unreadable one 503 CONSENT_UNAVAILABLE", async () => {
    const { authRefusalResponse, consentRefusal } = await import("../requestAuthRefusal");
    const missing = authRefusalResponse("chat", "consent_missing");
    expect(missing.status).toBe(403);
    expect(await missing.json()).toEqual(CONSENT_REQUIRED_BODY);
    const unavailable = authRefusalResponse("chat", "consent_unavailable");
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({
      error: "Something went wrong on our end. Please check back in a moment.",
      code: "CONSENT_UNAVAILABLE",
    });
    expect(consentRefusal("token_rejected")).toBeNull();
    expect(consentRefusal("auth_unreachable")).toBeNull();
  });
});

describe("routes that write their own refusal answer a missing acceptance with 403", () => {
  async function expectRefused(res: Response): Promise<void> {
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.code).toBe("CONSENT_REQUIRED");
    expect(state.getUserCalls).toBe(1);
    expect(state.consentReads).toBe(1);
    expect(state.adminClients).toBe(0);
  }

  it("T9 householdGate", async () => {
    const { GET } = await import("../../app/api/household/route");
    await expectRefused(await GET(request("https://noor.test/api/household", "GET")));
  });

  it("T10 PUT /api/finance/safety-floor", async () => {
    const { PUT } = await import("../../app/api/finance/safety-floor/route");
    await expectRefused(
      await PUT(request("https://noor.test/api/finance/safety-floor", "PUT", undefined, { floorCents: 100 }))
    );
  });

  it("T11 POST /api/auth/set-password", async () => {
    const { POST } = await import("../../app/api/auth/set-password/route");
    await expectRefused(
      await POST(request("https://noor.test/api/auth/set-password", "POST", undefined, { password: "Abcdef1!" }))
    );
  });

  it("T12 POST /api/auth/clear-password-marker", async () => {
    const { POST } = await import("../../app/api/auth/clear-password-marker/route");
    await expectRefused(await POST(request("https://noor.test/api/auth/clear-password-marker", "POST")));
  });
});

describe("requireAdmin", () => {
  it("T13 denies an admin who has not accepted, and admits one who has", async () => {
    state.adminUsable = true;
    const { requireAdmin } = await import("../apiAuth");
    expect(await requireAdmin(request("https://noor.test/api/admin/cron-runs", "GET"))).toBeNull();
    state.consentError = { code: "57014" };
    expect(await requireAdmin(request("https://noor.test/api/admin/cron-runs", "GET"))).toBeNull();
    state.consentError = null;
    state.consentRows = acceptedConsentRows();
    expect(await requireAdmin(request("https://noor.test/api/admin/cron-runs", "GET"))).toEqual({
      userId: USER.id,
      email: USER.email,
      role: "operator",
    });
  });
});

describe("an acceptance that could not be read is logged where the refusal is written", () => {
  const LEVELS = ["error", "warn", "info", "log"] as const;

  function loggedLines(): Array<[string, string]> {
    return spies.flatMap((spy, i) =>
      spy.mock.calls.map((call) => [LEVELS[i], call.map(String).join(" ")] as [string, string])
    );
  }

  function expectNoIdentity(lines: Array<[string, string]>): void {
    const all = lines.map(([, line]) => line).join("\n");
    for (const secret of [USER.id, USER.email, BEARER]) expect(all, secret).not.toContain(secret);
  }

  const paths: Array<{
    name: string;
    line: [string, string];
    run: () => Promise<Response | null>;
    admin?: boolean;
  }> = [
    {
      name: "householdGate",
      line: ["warn", "[household] route=gate outcome=consent_unavailable"],
      run: async () => (await import("../../app/api/household/route")).GET(
        request("https://noor.test/api/household", "GET")
      ),
    },
    {
      name: "PUT /api/finance/safety-floor",
      line: ["warn", "[engine-settings] route=safety-floor outcome=consent_unavailable"],
      run: async () => (await import("../../app/api/finance/safety-floor/route")).PUT(
        request("https://noor.test/api/finance/safety-floor", "PUT", undefined, { floorCents: 100 })
      ),
    },
    {
      name: "POST /api/auth/set-password",
      line: ["warn", "[set-password] outcome=consent_unavailable"],
      run: async () => (await import("../../app/api/auth/set-password/route")).POST(
        request("https://noor.test/api/auth/set-password", "POST", undefined, { password: "Abcdef1!" })
      ),
    },
    {
      name: "POST /api/auth/clear-password-marker",
      line: ["warn", "[password-marker] outcome=consent_unavailable"],
      run: async () => (await import("../../app/api/auth/clear-password-marker/route")).POST(
        request("https://noor.test/api/auth/clear-password-marker", "POST")
      ),
    },
    {
      name: "POST /api/survey",
      line: ["warn", "[survey] route=auth outcome=consent_unavailable"],
      run: async () => (await import("../../app/api/survey/route")).POST(
        request("https://noor.test/api/survey", "POST", undefined, { first_name: "Sentinel" })
      ),
    },
    {
      name: "requireAdmin",
      line: ["error", "requireAdmin: consent read unavailable"],
      admin: true,
      run: async () => {
        const result = await (await import("../apiAuth")).requireAdmin(
          request("https://noor.test/api/admin/cron-runs", "GET")
        );
        expect(result).toBeNull();
        return null;
      },
    },
  ];

  for (const path of paths) {
    it(`T28 ${path.name}: one fixed line for an unreadable acceptance, none for a missing one`, async () => {
      state.adminUsable = Boolean(path.admin);

      state.consentError = { code: "57014" };
      const res = await path.run();
      if (res) {
        expect(res.status).toBe(503);
        expect((await res.json()).code).toBe("CONSENT_UNAVAILABLE");
      }
      const unavailable = loggedLines();
      expect(unavailable).toEqual([path.line]);
      expectNoIdentity(unavailable);

      for (const spy of spies) spy.mockClear();
      state.consentError = null;
      state.consentRows = [];
      await path.run();
      expect(loggedLines()).toEqual([]);
    });
  }
});

describe("POST /api/survey", () => {
  it("T14 a signed-in submit without the acceptance is 403, and nothing is written", async () => {
    const { POST } = await import("../../app/api/survey/route");
    const res = await POST(
      request("https://noor.test/api/survey", "POST", undefined, {
        first_name: "Sentinel",
        monthly_income: 1000,
        monthly_budget: 500,
      })
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      success: false,
      message: CONSENT_REQUIRED_BODY.error,
      code: "CONSENT_REQUIRED",
    });
    expect(state.consentReads).toBe(1);
    expect(state.adminClients).toBe(0);
  });

  it("T21 a request with no Authorization header is the signup step, outside the check", async () => {
    process.env.SIGNUP_DISABLED = "true";
    const { POST } = await import("../../app/api/survey/route");
    const res = await POST(
      request("https://noor.test/api/survey", "POST", null, { email: "a@example.test" })
    );
    const json = await res.json();
    // The signup pause's own answer: the step ran.
    expect(json.message).toMatch(/^New signups are temporarily paused\./);
    expect(json.code).toBeUndefined();
    expect(state.getUserCalls).toBe(0);
    expect(state.consentReads).toBe(0);
  });
});

describe("a token is verified in one place", () => {
  it("TD1 .auth.getUser( is called only by resolveRequestAuth, requireAdmin and the page middleware", () => {
    const sites: string[] = [];
    codeBySourceFile().forEach((source, file) => {
      const count = (source.match(/\.auth\.getUser\(/g) || []).length;
      for (let i = 0; i < count; i++) sites.push(file);
    });
    expect(sites.sort()).toEqual(["lib/apiAuth.ts", "lib/apiAuth.ts", "middleware.ts"]);
  });

  it("TD3 nothing outside apiAuth.ts calls the helpers that drop the refusal's cause", () => {
    // They answer null for every cause, a missing acceptance included, so a
    // route on them would answer it as a sign-in failure (401).
    expectAllowlistHolds(codeBySourceFile(), {
      name: "getAuthenticatedUserFromRequest / getAuthenticatedUserIdFromRequest",
      pattern: /\bgetAuthenticatedUser(Id)?FromRequest\b/,
      allowed: {
        "lib/apiAuth.ts": "defines them",
      },
    });
  });

  it("TD2 no other way to read a token's claims is used", () => {
    const offenders: string[] = [];
    codeBySourceFile().forEach((source, file) => {
      if (/\bgetClaims\s*\(/.test(source)) offenders.push(`${file}: getClaims`);
      if (/from\s+["'](jose|jsonwebtoken|jwt-decode|jws)["']|require\(\s*["'](jose|jsonwebtoken|jwt-decode|jws)["']\s*\)/.test(source)) {
        offenders.push(`${file}: a JWT library`);
      }
      if (/\bgetUser\s*\(\s*[A-Za-z_$]/.test(source) && !/\.auth\.getUser\(/.test(source)) {
        offenders.push(`${file}: getUser through another name`);
      }
    });
    expect(offenders).toEqual([]);
  });
});
