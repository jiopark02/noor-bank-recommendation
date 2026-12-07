import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authRefusalResponse } from "../requestAuthRefusal";
import type { AuthFailureCause } from "../authFailureCause";

/**
 * The answer to a refused request, by cause.
 *
 * Mutations that turn this file red:
 *   - a configuration cause answered 401                  -> T1
 *   - the auth_unreachable answer removed or made a 401   -> T2
 *   - a cause about the request answered 503              -> T3
 *   - a 401 logged, or a 503 logged in another shape      -> T4
 */

const SERVER_FAULT = "Something went wrong on our end. Please check back in a moment.";
const AUTH_UNAVAILABLE =
  "We couldn't confirm your sign-in right now. Please try again in a moment.";

let spies: Array<ReturnType<typeof vi.spyOn>> = [];

function lines(): string[] {
  return spies.flatMap((spy) => spy.mock.calls).map((args) => args.map(String).join(" "));
}

beforeEach(() => {
  spies = (["error", "warn", "info", "log"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {})
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function answer(cause: AuthFailureCause) {
  const res = authRefusalResponse("plaid-connections", cause);
  return { status: res.status, json: await res.json() };
}

describe("authRefusalResponse", () => {
  it.each<AuthFailureCause>(["supabase_unconfigured", "client_unavailable"])(
    "T1: %s is our configuration: 503 ADMIN_UNCONFIGURED",
    async (cause) => {
      expect(await answer(cause)).toEqual({
        status: 503,
        json: { error: SERVER_FAULT, code: "ADMIN_UNCONFIGURED" },
      });
    }
  );

  it("T2: an auth server with no usable answer: 503 AUTH_UNAVAILABLE", async () => {
    expect(await answer("auth_unreachable")).toEqual({
      status: 503,
      json: { error: AUTH_UNAVAILABLE, code: "AUTH_UNAVAILABLE" },
    });
  });

  it.each<AuthFailureCause>(["no_header", "not_bearer", "empty_token", "token_rejected"])(
    "T3: %s is about the request: the plain 401 with no code",
    async (cause) => {
      expect(await answer(cause)).toEqual({ status: 401, json: { error: "Unauthorized" } });
    }
  );

  it("T4: only a 503 is logged, as one fixed line per cause", async () => {
    for (const cause of ["no_header", "not_bearer", "empty_token", "token_rejected"] as const) {
      await answer(cause);
    }
    expect(lines()).toEqual([]);

    for (const cause of ["supabase_unconfigured", "client_unavailable", "auth_unreachable"] as const) {
      await answer(cause);
    }
    expect(lines()).toEqual([
      "[auth-gate] route=plaid-connections refused=supabase_unconfigured",
      "[auth-gate] route=plaid-connections refused=client_unavailable",
      "[auth-gate] route=plaid-connections refused=auth_unreachable",
    ]);
  });
});
