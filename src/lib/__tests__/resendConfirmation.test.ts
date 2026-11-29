import { describe, it, expect, vi } from "vitest";
import {
  checkResendRequest,
  generatePlaceholderPassword,
  runResendConfirmation,
  RESEND_ACCEPTED_MESSAGE,
} from "../resendConfirmation";
import type { ConfirmationMailDeps } from "../emailSignup";
import { validatePassword } from "../validation";

/**
 * The resend-confirmation decision, executed with injected fakes. The answer
 * is decided before any lookup (checkResendRequest); the work runs after it
 * (runResendConfirmation).
 *
 * Mutations and the test each one turns red:
 *   M10 a confirmed account mailed                          -> X7
 *   M11 the claim removed                                   -> X2
 *   M12 a claim error treated as claimed                    -> X3
 *   M13 generateLink data replaced by {}                    -> X4
 *   a user without the first-password mark mailed           -> X10
 *   an account created for an address with none             -> X11
 *   the answer depending on anything but the address format -> X1b
 *   the default logger writing every line as an error       -> LV3
 */

const EMAIL = "Person.Name@Example.com";
const NORMALIZED = "person.name@example.com";
const USER_ID = "4f1c2a9e-0000-4000-8000-000000000001";
const APP = "https://noor.example";
const METADATA = { first_name: "Ann", last_name: "Lee", extra: { k: 1 } };
const BODY_PASSWORD = "Body#Pass1";

type Spied = ConfirmationMailDeps & {
  lookup: ReturnType<typeof vi.fn>;
  getAuthUser: ReturnType<typeof vi.fn>;
  claimConfirmationSend: ReturnType<typeof vi.fn>;
  generateSignupLink: ReturnType<typeof vi.fn>;
  sendConfirmationEmail: ReturnType<typeof vi.fn>;
  log: ReturnType<typeof vi.fn>;
};

function authUser(overrides: Record<string, unknown> = {}) {
  return {
    user: {
      email: NORMALIZED,
      emailConfirmed: false,
      appMetadata: { provider: "email", password_unset: true },
      userMetadata: METADATA,
      ...overrides,
    },
    error: null,
  };
}

function deps(overrides: Partial<ConfirmationMailDeps> = {}): Spied {
  return {
    lookup: vi.fn(async () => ({ kind: "found", userId: USER_ID, confirmed: false })),
    getAuthUser: vi.fn(async () => authUser()),
    claimConfirmationSend: vi.fn(async () => "claimed" as const),
    generateSignupLink: vi.fn(async () => ({ userId: USER_ID, hashedToken: "tok_1", error: null })),
    sendConfirmationEmail: vi.fn(async () => true),
    randomPassword: generatePlaceholderPassword,
    appUrl: APP,
    log: vi.fn(),
    ...overrides,
  } as Spied;
}

const REQUEST = { email: ` ${EMAIL} `, password: BODY_PASSWORD };
const ACCEPTED = { status: 200, body: { success: true, message: RESEND_ACCEPTED_MESSAGE } };

function lines(d: Spied): string[] {
  return d.log.mock.calls.map((c) => String(c[0]));
}

/** Every branch after the answer, the deps that produce it, and its log line. */
const BRANCHES: Array<[string, Partial<ConfirmationMailDeps>]> = [
  ["branch=unconfirmed outcome=sent", {}],
  ["branch=none outcome=nothing_to_send", { lookup: vi.fn(async () => ({ kind: "none" as const })) }],
  [
    "branch=confirmed outcome=nothing_to_send",
    { lookup: vi.fn(async () => ({ kind: "found" as const, userId: USER_ID, confirmed: true })) },
  ],
  ["branch=unknown outcome=lookup_error", { lookup: vi.fn(async () => ({ kind: "error" as const })) }],
  ["branch=unconfirmed outcome=no_auth_user", { getAuthUser: vi.fn(async () => ({ user: null, error: null })) }],
  [
    "branch=unconfirmed outcome=auth_read_error code=unexpected_failure",
    { getAuthUser: vi.fn(async () => ({ user: null, error: { code: "unexpected_failure" } })) },
  ],
  [
    "branch=unconfirmed outcome=auth_confirmed",
    { getAuthUser: vi.fn(async () => authUser({ emailConfirmed: true })) },
  ],
  [
    "branch=unconfirmed outcome=email_mismatch",
    { getAuthUser: vi.fn(async () => authUser({ email: "other@example.com" })) },
  ],
  [
    "branch=unconfirmed outcome=legacy_unmarked",
    { getAuthUser: vi.fn(async () => authUser({ appMetadata: { provider: "email" } })) },
  ],
  ["branch=unconfirmed outcome=held", { claimConfirmationSend: vi.fn(async () => "held" as const) }],
  ["branch=unconfirmed outcome=claim_error", { claimConfirmationSend: vi.fn(async () => "error" as const) }],
  [
    "branch=unconfirmed outcome=link_error code=unexpected_failure",
    {
      generateSignupLink: vi.fn(async () => ({
        userId: null,
        hashedToken: null,
        error: { code: "unexpected_failure" },
      })),
    },
  ],
  [
    "branch=unconfirmed outcome=link_id_mismatch",
    { generateSignupLink: vi.fn(async () => ({ userId: "other-id", hashedToken: "t", error: null })) },
  ],
  ["branch=unconfirmed outcome=send_failed", { sendConfirmationEmail: vi.fn(async () => false) }],
  [
    "branch=unknown outcome=threw code=none",
    {
      lookup: vi.fn(async () => {
        throw new Error("boom " + NORMALIZED);
      }),
    },
  ],
];

describe("the answer", () => {
  it("X1 any well-formed address gets the same 200 body, decided before any lookup", () => {
    for (const body of [REQUEST, { email: "x@example.com" }, { email: NORMALIZED, other: 1 }]) {
      const check = checkResendRequest(body);
      expect(check.kind).toBe("proceed");
      expect(check.result).toEqual(ACCEPTED);
    }
    expect(checkResendRequest(REQUEST)).toMatchObject({ email: NORMALIZED });
  });

  it("X1b a malformed or missing email is the only other answer, 400", () => {
    for (const body of [{}, { email: "a@b" }, { email: 42 }, null, "x"]) {
      expect(checkResendRequest(body).result.status).toBe(400);
    }
  });
});

describe("the work after the answer", () => {
  it.each(BRANCHES)("X1c %s: one log line for the branch", async (line, o) => {
    const d = deps(o);
    await expect(runResendConfirmation(NORMALIZED, d)).resolves.toBeUndefined();
    expect(lines(d)).toEqual(["[resend-confirmation] " + line]);
  });

  it("X2 held: no link and no email", async () => {
    const d = deps({ claimConfirmationSend: vi.fn(async () => "held" as const) });
    await runResendConfirmation(NORMALIZED, d);
    expect(d.claimConfirmationSend).toHaveBeenCalledWith(USER_ID);
    expect(d.generateSignupLink).not.toHaveBeenCalled();
    expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
  });

  it("X3 claim error: no link and no email", async () => {
    const d = deps({ claimConfirmationSend: vi.fn(async () => "error" as const) });
    await runResendConfirmation(NORMALIZED, d);
    expect(d.generateSignupLink).not.toHaveBeenCalled();
    expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
  });

  it("X4 generateLink gets the Auth user's own metadata object, unchanged", async () => {
    const d = deps();
    await runResendConfirmation(NORMALIZED, d);
    const args = d.generateSignupLink.mock.calls[0][0];
    expect(args.data).toBe(METADATA);
    expect(args.data).toEqual({ first_name: "Ann", last_name: "Lee", extra: { k: 1 } });
    expect(args.email).toBe(NORMALIZED);
  });

  it("X5 the password is a random one that passes the signup policy", async () => {
    const d = deps();
    await runResendConfirmation(NORMALIZED, d);
    const { password } = d.generateSignupLink.mock.calls[0][0];
    expect(password).not.toBe(BODY_PASSWORD);
    expect(validatePassword(password).isValid).toBe(true);
    for (let i = 0; i < 200; i++) {
      expect(validatePassword(generatePlaceholderPassword()).isValid).toBe(true);
    }
    expect(generatePlaceholderPassword()).not.toBe(generatePlaceholderPassword());
  });

  it("X6 sends the fragment link built from the token, to the address", async () => {
    const d = deps();
    await runResendConfirmation(NORMALIZED, d);
    expect(d.sendConfirmationEmail).toHaveBeenCalledWith(
      NORMALIZED,
      APP + "/auth/callback#token_hash=tok_1&type=signup"
    );
  });

  it.each([
    "branch=none outcome=nothing_to_send",
    "branch=confirmed outcome=nothing_to_send",
    "branch=unconfirmed outcome=email_mismatch",
    "branch=unconfirmed outcome=no_auth_user",
    "branch=unconfirmed outcome=auth_confirmed",
    "branch=unknown outcome=lookup_error",
  ])("X7 %s: no claim, no link, no email", async (line) => {
    const d = deps(BRANCHES.find(([l]) => l === line)![1]);
    await runResendConfirmation(NORMALIZED, d);
    expect(d.claimConfirmationSend).not.toHaveBeenCalled();
    expect(d.generateSignupLink).not.toHaveBeenCalled();
    expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
  });

  it("X8 a link for another user id is not sent", async () => {
    const d = deps(BRANCHES.find(([l]) => l === "branch=unconfirmed outcome=link_id_mismatch")![1]);
    await runResendConfirmation(NORMALIZED, d);
    expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
  });

  it("X10 a user without the first-password mark is never mailed", async () => {
    for (const appMetadata of [{}, { password_unset: "true" }, { password_unset: false }]) {
      const d = deps({ getAuthUser: vi.fn(async () => authUser({ appMetadata })) });
      await runResendConfirmation(NORMALIZED, d);
      expect(d.claimConfirmationSend).not.toHaveBeenCalled();
      expect(d.generateSignupLink).not.toHaveBeenCalled();
      expect(d.sendConfirmationEmail).not.toHaveBeenCalled();
    }
  });

  it("X11 an address with no account gets no generateLink: this route creates nothing", async () => {
    const d = deps({ lookup: vi.fn(async () => ({ kind: "none" as const })) });
    await runResendConfirmation(NORMALIZED, d);
    expect(d.generateSignupLink).not.toHaveBeenCalled();
    expect(d.getAuthUser).not.toHaveBeenCalled();
  });
});

describe("log lines", () => {
  it.each(BRANCHES)("X9 %s: no email address in the log", async (_l, o) => {
    const d = deps(o);
    await runResendConfirmation(NORMALIZED, d);
    for (const line of lines(d)) {
      expect(line.toLowerCase()).not.toContain(NORMALIZED);
      expect(line.toLowerCase()).not.toContain("@");
    }
  });

  it("LV3 without an injected logger, each line goes to the console method of its level only", async () => {
    const methods = ["info", "warn", "error", "log"] as const;
    const cases: Array<[Partial<ConfirmationMailDeps>, "info" | "warn" | "error", string]> = [
      [
        { lookup: vi.fn(async () => ({ kind: "none" as const })) },
        "info",
        "[resend-confirmation] branch=none outcome=nothing_to_send",
      ],
      [{}, "info", "[resend-confirmation] branch=unconfirmed outcome=sent"],
      [
        { getAuthUser: vi.fn(async () => authUser({ appMetadata: { provider: "email" } })) },
        "warn",
        "[resend-confirmation] branch=unconfirmed outcome=legacy_unmarked",
      ],
      [
        { lookup: vi.fn(async () => ({ kind: "error" as const })) },
        "error",
        "[resend-confirmation] branch=unknown outcome=lookup_error",
      ],
    ];
    for (const [overrides, level, line] of cases) {
      const spies = methods.map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
      try {
        const d = deps(overrides);
        delete (d as Partial<ConfirmationMailDeps>).log;
        await runResendConfirmation(NORMALIZED, d);
        methods.forEach((m, i) => {
          expect(spies[i].mock.calls, m).toEqual(m === level ? [[line]] : []);
        });
      } finally {
        spies.forEach((spy) => spy.mockRestore());
      }
    }
  });
});
