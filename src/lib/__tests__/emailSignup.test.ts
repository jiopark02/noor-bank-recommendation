import { describe, it, expect, vi } from "vitest";
import {
  AuthApiError,
  AuthRetryableFetchError,
} from "@supabase/supabase-js";
import {
  checkSignupRequest,
  runSignupStepOne,
  SIGNUP_ACCEPTED_MESSAGE,
  SIGNUP_PAUSED_MESSAGE,
  type SignupMailDeps,
} from "../emailSignup";
import { validatePassword } from "../validation";

/**
 * The first step of an email signup, executed with injected fakes. Auth
 * errors are real auth-js error instances, so the retryable check sees what
 * the admin API would return.
 *
 * checkSignupRequest decides the answer before any lookup. runSignupStepOne
 * is what the route runs after the answer has gone.
 *
 * The generateLink fake rotates its token on every call (rotatingLinks), as
 * the server does, so "the token sent" can be checked against the only token
 * that would still work.
 *
 * Mutations and the tests each one turns red:
 *   the pause gate after the address check, or removed       -> G2, V1
 *   the answer depending on anything but the format          -> A1
 *   the request's password or names passed to generateLink   -> C1
 *   a profile or survey row written                           -> S1 (no such dependency exists)
 *   the pre-claim (first) token sent                          -> S1
 *   the mark skipped, or written after the token that is sent -> S1
 *   (the mark's key and value are the route adapter's: surveyRouteResignup RR4)
 *   a failed mark not rolled back, or still mailed            -> F1, F1b
 *   the rollback's retry removed / unbounded                  -> R2, R3, R4
 *   user_not_found / 404 not treated as already gone          -> R6, R7
 *   a held or failed claim still making a token               -> S3, RS2, RS3
 *   a failed lookup read as "none"                            -> RS4
 *   the confirmed check removed (confirmed account re-linked) -> RS11
 *   the account-exists email sent without a claim             -> RS11b
 *   a user without the mark mailed                            -> LG1
 *   an Auth read error read as "no user"                      -> RS13
 *   the Auth email's trim / lower-casing removed              -> RS17
 *   an address or name in a log line                         -> L1
 *   a throw escaping after the answer                         -> TH1
 */

const EMAIL = "Person.Name@Example.com";
const NORMALIZED = "person.name@example.com";
const USER_ID = "4f1c2a9e-0000-4000-8000-000000000001";
const OTHER_ID = "4f1c2a9e-0000-4000-8000-0000000000ff";
const APP = "https://noor.example";
const STORED_METADATA = { first_name: "Stored", last_name: "Row" };

/** The confirmation link for a token. */
function linkFor(token: string): string {
  return APP + "/auth/callback#token_hash=" + token + "&type=signup";
}

/**
 * generateLink as the server behaves for an unconfirmed user: every call
 * replaces the token, so only the token of the LAST call still works. The
 * n-th call returns "tok_<n>".
 */
function rotatingLinks(userId: string = USER_ID) {
  let n = 0;
  return vi.fn(async () => {
    n += 1;
    return { userId, hashedToken: "tok_" + n, error: null };
  });
}

function authUser(overrides: Record<string, unknown> = {}) {
  return {
    user: {
      email: NORMALIZED,
      emailConfirmed: false,
      appMetadata: { provider: "email", password_unset: true },
      userMetadata: STORED_METADATA,
      ...overrides,
    },
    error: null,
  };
}

type Spied = SignupMailDeps & {
  lookup: ReturnType<typeof vi.fn>;
  getAuthUser: ReturnType<typeof vi.fn>;
  generateSignupLink: ReturnType<typeof vi.fn>;
  markPasswordUnset: ReturnType<typeof vi.fn>;
  deleteAuthUser: ReturnType<typeof vi.fn>;
  claimConfirmationSend: ReturnType<typeof vi.fn>;
  sendConfirmationEmail: ReturnType<typeof vi.fn>;
  sendAccountExistsEmail: ReturnType<typeof vi.fn>;
  randomPassword: ReturnType<typeof vi.fn>;
  log: ReturnType<typeof vi.fn>;
};

let passwordCounter = 0;

/** Defaults: the address is new. */
function deps(overrides: Partial<SignupMailDeps> = {}): Spied {
  return {
    lookup: vi.fn(async () => ({ kind: "none" })),
    getAuthUser: vi.fn(async () => authUser()),
    generateSignupLink: rotatingLinks(),
    markPasswordUnset: vi.fn(async () => ({ error: null })),
    deleteAuthUser: vi.fn(async () => ({ error: null })),
    claimConfirmationSend: vi.fn(async () => "claimed" as const),
    sendConfirmationEmail: vi.fn(async () => true),
    sendAccountExistsEmail: vi.fn(async () => true),
    randomPassword: vi.fn(() => "Rand#0m" + ++passwordCounter),
    appUrl: APP,
    log: vi.fn(),
    ...overrides,
  } as Spied;
}

/** Deps for an address that belongs to an unconfirmed, marked user. */
function unconfirmedDeps(overrides: Partial<SignupMailDeps> = {}): Spied {
  return deps({
    lookup: vi.fn(async () => ({ kind: "found", userId: USER_ID, confirmed: false })),
    ...overrides,
  });
}

/** Deps for an address that belongs to a confirmed user. */
function confirmedDeps(overrides: Partial<SignupMailDeps> = {}): Spied {
  return deps({
    lookup: vi.fn(async () => ({ kind: "found", userId: USER_ID, confirmed: true })),
    ...overrides,
  });
}

function logLines(d: Spied): string[] {
  return d.log.mock.calls.map((call) => String(call[0]));
}

/**
 * The one email sent carries the token of the LAST generateLink call (the only
 * one still valid under rotatingLinks), and that call came after the claim.
 */
function expectSentLatestAfterClaim(d: Spied): void {
  const calls = d.generateSignupLink.mock.calls.length;
  expect(calls).toBeGreaterThan(0);
  expect(d.sendConfirmationEmail).toHaveBeenCalledTimes(1);
  expect(d.sendConfirmationEmail.mock.calls[0]).toEqual([NORMALIZED, linkFor("tok_" + calls)]);
  expect(d.claimConfirmationSend).toHaveBeenCalledTimes(1);
  const claimOrder = d.claimConfirmationSend.mock.invocationCallOrder[0];
  const lastLinkOrder = d.generateSignupLink.mock.invocationCallOrder[calls - 1];
  expect(lastLinkOrder).toBeGreaterThan(claimOrder);
}

const ACCEPTED = { status: 200, body: { success: true, message: SIGNUP_ACCEPTED_MESSAGE } };

describe("the answer, before any lookup", () => {
  it("G2 the pause gate answers 403 when on and lets a valid address through when off", () => {
    const paused = checkSignupRequest({ email: EMAIL }, () => true);
    expect(paused).toEqual({
      kind: "respond",
      result: { status: 403, body: { success: false, message: SIGNUP_PAUSED_MESSAGE } },
    });
    expect(checkSignupRequest({ email: EMAIL }, () => false)).toEqual({
      kind: "proceed",
      email: NORMALIZED,
      result: ACCEPTED,
    });
  });

  it("V1 a paused signup answers 403 whatever the address is", () => {
    for (const email of [undefined, "", "a@b", 42, EMAIL]) {
      expect(checkSignupRequest({ email }, () => true).result.status).toBe(403);
    }
  });

  it.each([
    [undefined],
    [""],
    ["   "],
    [42],
    [{}],
    [["a@b.co"]],
    ["a@b"],
    ["a b@c.co"],
    ["@example.com"],
    ["ann@"],
  ])("V2 an address that is missing or malformed (%j) is 400", (email) => {
    const check = checkSignupRequest({ email }, () => false);
    expect(check.result).toEqual({
      status: 400,
      body: { success: false, message: "Please enter a valid email address" },
    });
  });

  it("V4b an address over 320 characters is 400", () => {
    const long = "a".repeat(309) + "@example.com";
    expect(long.length).toBe(321);
    expect(checkSignupRequest({ email: long }, () => false).result.status).toBe(400);
  });

  it("A1 every well-formed address gets the same 200 body, whatever else the body holds", () => {
    const bodies = [
      { email: EMAIL },
      { email: "someone@else.example" },
      { email: EMAIL, password: "x", first_name: "Ann", monthly_income: "bad" },
    ];
    for (const body of bodies) {
      expect(checkSignupRequest(body, () => false).result).toEqual(ACCEPTED);
    }
  });
});

describe("a new address", () => {
  it("S1 creates the user with empty metadata, marks it, claims, makes a new token and sends it", async () => {
    const d = deps();
    await runSignupStepOne(NORMALIZED, d);

    expect(d.lookup).toHaveBeenCalledWith(NORMALIZED);
    expect(d.generateSignupLink).toHaveBeenCalledTimes(2);
    expect(d.markPasswordUnset.mock.calls).toEqual([[USER_ID]]);
    expect(d.markPasswordUnset.mock.invocationCallOrder[0]).toBeGreaterThan(
      d.generateSignupLink.mock.invocationCallOrder[0]
    );
    expect(d.claimConfirmationSend.mock.invocationCallOrder[0]).toBeGreaterThan(
      d.markPasswordUnset.mock.invocationCallOrder[0]
    );
    expectSentLatestAfterClaim(d);
    expect(d.deleteAuthUser).not.toHaveBeenCalled();
    expect(d.sendAccountExistsEmail).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual(["[signup-step1] branch=none outcome=sent"]);
  });

  it("C1 generateLink gets the address, a random password and empty metadata on both calls", async () => {
    const d = deps();
    await runSignupStepOne(NORMALIZED, d);
    for (const [args] of d.generateSignupLink.mock.calls) {
      expect(Object.keys(args).sort()).toEqual(["data", "email", "password"]);
      expect(args.email).toBe(NORMALIZED);
      expect(args.data).toEqual({});
      expect(args.password).toMatch(/^Rand#0m\d+$/);
    }
    expect(d.randomPassword).toHaveBeenCalledTimes(2);
  });

  it("C1b a refused creation is logged by code; nothing is marked, claimed or sent", async () => {
    const d = deps({
      generateSignupLink: vi.fn(async () => ({
        userId: null,
        hashedToken: null,
        error: { code: "email_exists" },
      })),
    });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.markPasswordUnset).not.toHaveBeenCalled();
    expect(d.claimConfirmationSend).not.toHaveBeenCalled();
    expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual(["[signup-step1] branch=none outcome=link_error code=email_exists"]);
  });

  it("C1c an empty creation answer is a link error without a code", async () => {
    const d = deps({
      generateSignupLink: vi.fn(async () => ({ userId: null, hashedToken: null, error: null })),
    });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.markPasswordUnset).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual(["[signup-step1] branch=none outcome=link_error"]);
  });

  it.each(["held", "error"] as const)(
    "S3 a claim that is %s makes no second token and sends nothing",
    async (claim) => {
      const d = deps({ claimConfirmationSend: vi.fn(async () => claim) });
      await runSignupStepOne(NORMALIZED, d);
      expect(d.generateSignupLink).toHaveBeenCalledTimes(1);
      expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
      expect(logLines(d)).toEqual([
        "[signup-step1] branch=none outcome=" + (claim === "held" ? "held" : "claim_error"),
      ]);
    }
  );

  it("T1 the token after the claim refused: no send, no delete", async () => {
    let n = 0;
    const d = deps({
      generateSignupLink: vi.fn(async () => {
        n += 1;
        return n === 1
          ? { userId: USER_ID, hashedToken: "tok_1", error: null }
          : { userId: null, hashedToken: null, error: { code: "unexpected_failure" } };
      }),
    });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
    expect(d.deleteAuthUser).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual([
      "[signup-step1] branch=none outcome=link_error code=unexpected_failure",
    ]);
  });

  it("T2 the token after the claim belongs to another user: no send", async () => {
    let n = 0;
    const d = deps({
      generateSignupLink: vi.fn(async () => {
        n += 1;
        return { userId: n === 1 ? USER_ID : OTHER_ID, hashedToken: "tok_" + n, error: null };
      }),
    });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual(["[signup-step1] branch=none outcome=link_id_mismatch"]);
  });

  it("S2 a send that returns false or throws is logged as send_failed", async () => {
    const returned = deps({ sendConfirmationEmail: vi.fn(async () => false) });
    await runSignupStepOne(NORMALIZED, returned);
    expect(logLines(returned)).toEqual(["[signup-step1] branch=none outcome=send_failed"]);

    const thrown = deps({
      sendConfirmationEmail: vi.fn(async () => {
        throw new Error("smtp " + NORMALIZED);
      }),
    });
    await runSignupStepOne(NORMALIZED, thrown);
    expect(logLines(thrown)).toEqual(["[signup-step1] branch=none outcome=send_failed code=none"]);
  });
});

describe("a failed mark and the rollback", () => {
  it("F1 a mark refused: the user is deleted once, nothing is claimed or sent", async () => {
    const d = deps({ markPasswordUnset: vi.fn(async () => ({ error: { code: "unexpected_failure" } })) });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.deleteAuthUser.mock.calls).toEqual([[USER_ID]]);
    expect(d.claimConfirmationSend).not.toHaveBeenCalled();
    expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
    expect(d.generateSignupLink).toHaveBeenCalledTimes(1);
    expect(logLines(d)).toEqual([
      "[signup-step1] branch=none outcome=marker_failed code=unexpected_failure",
    ]);
  });

  it("F1b a mark that throws is handled the same way", async () => {
    const d = deps({
      markPasswordUnset: vi.fn(async () => {
        throw new Error("network");
      }),
    });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.deleteAuthUser).toHaveBeenCalledTimes(1);
    expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual(["[signup-step1] branch=none outcome=marker_failed code=none"]);
  });

  function markFails(deleteAuthUser: SignupMailDeps["deleteAuthUser"]): Spied {
    return deps({
      markPasswordUnset: vi.fn(async () => ({ error: { code: "unexpected_failure" } })),
      deleteAuthUser: vi.fn(deleteAuthUser),
    });
  }

  it("R1 a delete that returns an error is rollback_failed, with the user id for a person to act on", async () => {
    const d = markFails(async () => ({
      error: new AuthApiError("boom", 500, "unexpected_failure"),
    }));
    await runSignupStepOne(NORMALIZED, d);
    expect(d.deleteAuthUser).toHaveBeenCalledTimes(1);
    expect(logLines(d)).toEqual([
      "[signup-step1] branch=none outcome=rollback_failed code=unexpected_failure user_id=" + USER_ID,
    ]);
  });

  it("R2 a retryable error is retried once, and a successful retry is marker_failed", async () => {
    let n = 0;
    const d = markFails(async () => {
      n += 1;
      return n === 1
        ? { error: new AuthRetryableFetchError("gateway", 503) }
        : { error: null };
    });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.deleteAuthUser).toHaveBeenCalledTimes(2);
    expect(logLines(d)[0]).toContain("outcome=marker_failed");
  });

  it("R3 a second retryable error is not retried again", async () => {
    const d = markFails(async () => ({ error: new AuthRetryableFetchError("gateway", 503) }));
    await runSignupStepOne(NORMALIZED, d);
    expect(d.deleteAuthUser).toHaveBeenCalledTimes(2);
    expect(logLines(d)[0]).toContain("outcome=rollback_failed");
  });

  it("R4 a non-retryable error is not retried", async () => {
    const d = markFails(async () => ({ error: new AuthApiError("no", 400, "bad_request") }));
    await runSignupStepOne(NORMALIZED, d);
    expect(d.deleteAuthUser).toHaveBeenCalledTimes(1);
  });

  it("R5 a thrown delete is handled like a returned error", async () => {
    const d = markFails(async () => {
      throw new Error("network");
    });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.deleteAuthUser).toHaveBeenCalledTimes(1);
    expect(logLines(d)).toEqual([
      "[signup-step1] branch=none outcome=rollback_failed code=none user_id=" + USER_ID,
    ]);
  });

  it("R6 user_not_found means the user is already gone", async () => {
    const d = markFails(async () => ({ error: new AuthApiError("gone", 404, "user_not_found") }));
    await runSignupStepOne(NORMALIZED, d);
    expect(logLines(d)[0]).toContain("outcome=marker_failed");
  });

  it("R7 a 404 without a code is also already gone", async () => {
    const d = markFails(async () => ({ error: { status: 404 } }));
    await runSignupStepOne(NORMALIZED, d);
    expect(logLines(d)[0]).toContain("outcome=marker_failed");
  });
});

describe("an unconfirmed address", () => {
  it("RS1 a marked user: Auth read, claim, one token with the user's own metadata, send", async () => {
    const d = unconfirmedDeps();
    await runSignupStepOne(NORMALIZED, d);
    expect(d.getAuthUser.mock.calls).toEqual([[USER_ID]]);
    expect(d.generateSignupLink).toHaveBeenCalledTimes(1);
    expect(d.generateSignupLink.mock.calls[0][0].data).toBe(STORED_METADATA);
    expectSentLatestAfterClaim(d);
    expect(d.getAuthUser.mock.invocationCallOrder[0]).toBeLessThan(
      d.claimConfirmationSend.mock.invocationCallOrder[0]
    );
    expect(d.markPasswordUnset).not.toHaveBeenCalled();
    expect(d.deleteAuthUser).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual(["[signup-step1] branch=unconfirmed outcome=sent"]);
  });

  it("RS2 a held claim makes no token and sends nothing", async () => {
    const d = unconfirmedDeps({ claimConfirmationSend: vi.fn(async () => "held" as const) });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.generateSignupLink).not.toHaveBeenCalled();
    expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual(["[signup-step1] branch=unconfirmed outcome=held"]);
  });

  it("RS3 a claim error makes no token", async () => {
    const d = unconfirmedDeps({ claimConfirmationSend: vi.fn(async () => "error" as const) });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.generateSignupLink).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual(["[signup-step1] branch=unconfirmed outcome=claim_error"]);
  });

  it("LG1 a user without the mark (made by an earlier signup flow) is never mailed", async () => {
    for (const appMetadata of [{ provider: "email" }, {}, { password_unset: "true" }, { password_unset: 1 }]) {
      const d = unconfirmedDeps({ getAuthUser: vi.fn(async () => authUser({ appMetadata })) });
      await runSignupStepOne(NORMALIZED, d);
      expect(d.claimConfirmationSend).not.toHaveBeenCalled();
      expect(d.generateSignupLink).not.toHaveBeenCalled();
      expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
      expect(logLines(d)).toEqual(["[signup-step1] branch=unconfirmed outcome=legacy_unmarked"]);
    }
  });

  it("RS12 no Auth user behind the lookup: nothing is sent", async () => {
    const d = unconfirmedDeps({ getAuthUser: vi.fn(async () => ({ user: null, error: null })) });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.claimConfirmationSend).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual(["[signup-step1] branch=unconfirmed outcome=no_auth_user"]);
  });

  it("RS13 a failed Auth read sends nothing and is not read as 'no user'", async () => {
    const d = unconfirmedDeps({
      getAuthUser: vi.fn(async () => ({ user: null, error: { code: "unexpected_failure" } })),
    });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.claimConfirmationSend).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual([
      "[signup-step1] branch=unconfirmed outcome=auth_read_error code=unexpected_failure",
    ]);
  });

  it("RS14 an Auth user under another address sends nothing", async () => {
    const d = unconfirmedDeps({ getAuthUser: vi.fn(async () => authUser({ email: "other@example.com" })) });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.claimConfirmationSend).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual(["[signup-step1] branch=unconfirmed outcome=email_mismatch"]);
  });

  it("RS15 a user confirmed between the lookup and the read is not re-linked", async () => {
    const d = unconfirmedDeps({ getAuthUser: vi.fn(async () => authUser({ emailConfirmed: true })) });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.claimConfirmationSend).not.toHaveBeenCalled();
    expect(d.generateSignupLink).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual(["[signup-step1] branch=unconfirmed outcome=auth_confirmed"]);
  });

  it.each([[" Person.Name@Example.com "], ["PERSON.NAME@EXAMPLE.COM"]])(
    "RS17 an Auth address that differs only in spacing or case (%j) is the same user",
    async (stored) => {
      const d = unconfirmedDeps({ getAuthUser: vi.fn(async () => authUser({ email: stored })) });
      await runSignupStepOne(NORMALIZED, d);
      expectSentLatestAfterClaim(d);
    }
  );

  it("RS7 a token for another user is not sent", async () => {
    const d = unconfirmedDeps({ generateSignupLink: rotatingLinks(OTHER_ID) });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual(["[signup-step1] branch=unconfirmed outcome=link_id_mismatch"]);
  });

  it("RS16 a refused token after the claim sends nothing", async () => {
    const d = unconfirmedDeps({
      generateSignupLink: vi.fn(async () => ({
        userId: null,
        hashedToken: null,
        error: { code: "weak_password" },
      })),
    });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual([
      "[signup-step1] branch=unconfirmed outcome=link_error code=weak_password",
    ]);
  });

  it("RS18 an empty token answer after the claim sends nothing", async () => {
    const d = unconfirmedDeps({
      generateSignupLink: vi.fn(async () => ({ userId: USER_ID, hashedToken: null, error: null })),
    });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual(["[signup-step1] branch=unconfirmed outcome=link_error"]);
  });
});

describe("a confirmed address", () => {
  it("RS11 claims, then sends the account-exists email; no token, no Auth write", async () => {
    const d = confirmedDeps();
    await runSignupStepOne(NORMALIZED, d);
    expect(d.claimConfirmationSend.mock.calls).toEqual([[USER_ID]]);
    expect(d.sendAccountExistsEmail.mock.calls).toEqual([[NORMALIZED]]);
    expect(d.sendAccountExistsEmail.mock.invocationCallOrder[0]).toBeGreaterThan(
      d.claimConfirmationSend.mock.invocationCallOrder[0]
    );
    expect(d.generateSignupLink).not.toHaveBeenCalled();
    expect(d.markPasswordUnset).not.toHaveBeenCalled();
    expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual(["[signup-step1] branch=confirmed outcome=sent"]);
  });

  it.each(["held", "error"] as const)("RS11b a claim that is %s sends nothing", async (claim) => {
    const d = confirmedDeps({ claimConfirmationSend: vi.fn(async () => claim) });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.sendAccountExistsEmail).not.toHaveBeenCalled();
  });

  it("RS11c a failed account-exists send is logged", async () => {
    const d = confirmedDeps({ sendAccountExistsEmail: vi.fn(async () => false) });
    await runSignupStepOne(NORMALIZED, d);
    expect(logLines(d)).toEqual(["[signup-step1] branch=confirmed outcome=send_failed"]);
  });
});

describe("a failed lookup and a throw", () => {
  it("RS4 a failed lookup sends nothing and is not read as 'none'", async () => {
    const d = deps({ lookup: vi.fn(async () => ({ kind: "error" })) });
    await runSignupStepOne(NORMALIZED, d);
    expect(d.generateSignupLink).not.toHaveBeenCalled();
    expect(d.claimConfirmationSend).not.toHaveBeenCalled();
    expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
    expect(d.sendAccountExistsEmail).not.toHaveBeenCalled();
    expect(logLines(d)).toEqual(["[signup-step1] branch=unknown outcome=lookup_error"]);
  });

  it("TH1 nothing thrown escapes, a throwing logger included", async () => {
    const d = deps({
      lookup: vi.fn(async () => {
        throw new Error("boom " + NORMALIZED);
      }),
    });
    await expect(runSignupStepOne(NORMALIZED, d)).resolves.toBeUndefined();
    expect(logLines(d)).toEqual(["[signup-step1] branch=unknown outcome=threw code=none"]);

    const loud = deps({
      log: vi.fn(() => {
        throw new Error("logger down");
      }),
    });
    await expect(runSignupStepOne(NORMALIZED, loud)).resolves.toBeUndefined();
  });
});

describe("log lines", () => {
  it("L1 one line per run, and none carries the address or a name", async () => {
    const runs: Spied[] = [
      deps(),
      deps({ markPasswordUnset: vi.fn(async () => ({ error: { code: "x" } })) }),
      unconfirmedDeps(),
      unconfirmedDeps({ getAuthUser: vi.fn(async () => authUser({ appMetadata: {} })) }),
      confirmedDeps(),
      deps({ lookup: vi.fn(async () => ({ kind: "error" })) }),
    ];
    for (const d of runs) {
      await runSignupStepOne(NORMALIZED, d);
      expect(logLines(d)).toHaveLength(1);
      for (const line of logLines(d)) {
        expect(line.toLowerCase()).not.toContain(NORMALIZED);
        expect(line).not.toContain("@");
        expect(line).not.toContain("Stored");
      }
    }
  });

  it("MK1 the placeholder password the route passes meets the policy (generatePlaceholderPassword)", async () => {
    const { generatePlaceholderPassword } = await import("../resendConfirmation");
    const d = deps({ randomPassword: generatePlaceholderPassword });
    await runSignupStepOne(NORMALIZED, d);
    for (const [args] of d.generateSignupLink.mock.calls) {
      expect(validatePassword(args.password).isValid).toBe(true);
    }
  });
});
