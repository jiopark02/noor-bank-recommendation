import { describe, expect, it } from "vitest";
import path from "node:path";
import { readFileSync } from "node:fs";
import {
  SRC,
  codeBySourceFile,
  expectAllowlistHolds,
  relative,
  stripComments,
  walk,
} from "./sourceProbe";

/**
 * Source probe: every route file under src/app/api is classified, and a route
 * a signed-in user calls answers a refused authentication in one way.
 *
 * The rule (stated where routes are written, in requestAuthRefusal.ts):
 *   1. Supabase configuration, then authentication: the cause from
 *      resolveRequestAuth / authenticateWithCause goes to authRefusalResponse.
 *      Nothing of the route's own configuration is checked before it.
 *   2. Then the route's own configuration, with its own 503 and code.
 *   3. Then the work.
 * A cause about the request is a plain 401; one on our side is a 503 with a
 * code; only our side is logged. authRefusalResponse is the one place that
 * builds that answer.
 *
 * Kinds:
 *   gate             follows the rule; checked below
 *   exception        not a route a signed-in user calls, with the reason
 *   known-violation  a route a signed-in user calls that answers its refusal
 *                    another way, with what differs
 *
 * This reads text and executes nothing. A check made through a variable or
 * another helper is not seen here; the execution tests in
 * authRefusalRoutes.test.ts, plaidConnectAuthGate.test.ts and
 * routeConfigAfterAuth.test.ts cover the routes they name.
 *
 * Mutations that turn this file red:
 *   - a route file added without a row, or a row left for a deleted file -> R1
 *   - a gate route checking a setting before authenticating             -> R2
 *   - a gate route on a helper that drops the cause                     -> R3
 *   - a gate route writing its own 401 or "Unauthorized"                -> R3
 *   - a listed violation brought under the rule, its row unchanged      -> R4
 *   - an exception that takes a user by any helper, cause-dropping ones
 *     included, or asks the auth server directly                        -> R4
 *   - a new helper calling resolveRequestAuth, not listed               -> R5
 *   - a listed violation's handler no longer awaiting a helper that
 *     identifies the user (the call removed, or left unawaited)         -> R6
 */

type Kind = "gate" | "exception" | "known-violation";

type Row = { kind: Kind; reason: string };

const ROUTES: Record<string, Row> = {
  "app/api/chat/route.ts": {
    kind: "gate",
    reason: "chat and its history",
  },
  "app/api/plaid/connections/route.ts": {
    kind: "gate",
    reason: "the user's bank connections",
  },
  "app/api/account/delete/route.ts": {
    kind: "gate",
    reason: "account deletion",
  },
  "app/api/finance/summary/route.ts": {
    kind: "gate",
    reason: "the money figures",
  },
  "app/api/finance/deposit-accounts/route.ts": {
    kind: "gate",
    reason: "the deposit account evaluation",
  },
  "app/api/finance/tax-answer/route.ts": {
    kind: "gate",
    reason: "the user's answers about tax deadlines, read and written",
  },
  "app/api/plaid/create-link-token/route.ts": {
    kind: "gate",
    reason: "starting a new bank connection",
  },
  "app/api/plaid/exchange-token/route.ts": {
    kind: "gate",
    reason: "storing a new bank connection",
  },
  "app/api/plaid/disconnect/route.ts": {
    kind: "gate",
    reason: "removing a bank connection",
  },
  "app/api/plaid/relink/route.ts": {
    kind: "gate",
    reason: "re-linking a bank connection",
  },
  "app/api/account/export/route.ts": {
    kind: "gate",
    reason: "the account data export",
  },
  "app/api/account/residence/route.ts": {
    kind: "gate",
    reason: "the user's residence state, read and written",
  },
  "app/api/auth/sync-profile/route.ts": {
    kind: "gate",
    reason: "the profile row written after sign-in",
  },
  "app/api/consent/route.ts": {
    kind: "gate",
    reason: "recording the user's acceptance of the current legal documents",
  },
  "app/api/household/route.ts": {
    kind: "known-violation",
    reason: "householdGate: service-role key checked before the token, its own 401",
  },
  "app/api/household/invite/route.ts": {
    kind: "known-violation",
    reason: "householdGate: service-role key checked before the token, its own 401",
  },
  "app/api/household/invite/accept/route.ts": {
    kind: "known-violation",
    reason: "householdGate: service-role key checked before the token, its own 401",
  },
  "app/api/household/invite/preview/route.ts": {
    kind: "known-violation",
    reason: "householdGate: service-role key checked before the token, its own 401",
  },
  "app/api/household/leave/route.ts": {
    kind: "known-violation",
    reason: "householdGate: service-role key checked before the token, its own 401",
  },
  "app/api/household/sharing/route.ts": {
    kind: "known-violation",
    reason: "householdGate: service-role key checked before the token, its own 401",
  },
  "app/api/household/shared-accounts/route.ts": {
    kind: "known-violation",
    reason: "householdGate: service-role key checked before the token, its own 401",
  },
  "app/api/account/reauth/start/route.ts": {
    kind: "known-violation",
    reason: "reauthRouteGate: service-role key checked before the token, its own 401, logs the 401",
  },
  "app/api/account/reauth/verify/route.ts": {
    kind: "known-violation",
    reason: "reauthRouteGate: service-role key checked before the token, its own 401, logs the 401",
  },
  "app/api/account/sessions/sign-out-others/route.ts": {
    kind: "known-violation",
    reason: "service-role key checked before the token, its own 401",
  },
  "app/api/auth/set-password/route.ts": {
    kind: "known-violation",
    reason: "service-role key checked before the token, its own 401",
  },
  "app/api/auth/clear-password-marker/route.ts": {
    kind: "known-violation",
    reason: "service-role key checked before the token, its own 401",
  },
  "app/api/finance/safety-floor/route.ts": {
    kind: "known-violation",
    reason: "service-role key checked before the token, its own 401",
  },
  "app/api/survey/route.ts": {
    kind: "known-violation",
    reason: "the signed-in path writes its own 401; with no header it is the public signup step",
  },
  "app/api/admin/cron-runs/route.ts": {
    kind: "known-violation",
    reason: "requireAdmin: every failure, ours included, answers 403",
  },
  "app/api/admin/switches/route.ts": {
    kind: "known-violation",
    reason: "requireAdmin: every failure, ours included, answers 403",
  },
  "app/api/plaid/webhook/route.ts": {
    kind: "exception",
    reason: "called by Plaid, not a user; its gate is the Plaid-Verification check",
  },
  "app/api/cron/extract-facts/route.ts": {
    kind: "exception",
    reason: "called by the scheduler with CRON_SECRET, not a user",
  },
  "app/api/cron/summarize/route.ts": {
    kind: "exception",
    reason: "called by the scheduler with CRON_SECRET, not a user",
  },
  "app/api/cron/prune-household-invites/route.ts": {
    kind: "exception",
    reason: "called by the scheduler with CRON_SECRET, not a user",
  },
  "app/api/waitlist/route.ts": {
    kind: "exception",
    reason: "public: no sign-in",
  },
  "app/api/auth/resend-confirmation/route.ts": {
    kind: "exception",
    reason: "public: no sign-in",
  },
};

const RULE =
  "A route a signed-in user calls authenticates with resolveRequestAuth or " +
  "authenticateWithCause, answers a refusal only through authRefusalResponse " +
  "(src/lib/requestAuthRefusal.ts), and checks its own settings after that. " +
  "Classify every route file in src/lib/__tests__/apiRouteAuthRule.test.ts.";

function routeFiles(): string[] {
  return walk(path.join(SRC, "app", "api"))
    .filter((file) => path.basename(file) === "route.ts")
    .map(relative)
    .sort();
}

function code(file: string): string {
  return stripComments(readFileSync(path.join(SRC, file), "utf8"));
}

/** The text of each exported handler, from its `export` to the next one. */
function handlers(source: string): Array<{ method: string; text: string }> {
  const pattern = /export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE)\b/g;
  const starts: Array<{ method: string; at: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    starts.push({ method: match[1], at: match.index });
  }
  return starts.map((start, i) => ({
    method: start.method,
    text: source.slice(start.at, i + 1 < starts.length ? starts[i + 1].at : source.length),
  }));
}

const AUTH_CALL = /\b(resolveRequestAuth|authenticateWithCause)\(/;

/** A setting checked, a client built, or a 503 written, before authenticating. */
const BEFORE_AUTH =
  /\bisSupabaseConfigured\(|\bisSupabaseAdminConfigured\(|\bisPlaidConfigured\(|\bisPlaidTokenCryptoConfigured\(|process\.env|createAdminClient\(|createServerClient\(|status:\s*503/;

const CAUSE_DROPPING =
  /\b(getAuthenticatedUserFromRequest|getAuthenticatedUserIdFromRequest|requireAdmin|plaidAuthRefusal)\b/;

/** A 401 or an "Unauthorized" written by the route itself. */
const OWN_REFUSAL = /status:\s*401\b|\(\s*401\s*,|"Unauthorized"|'Unauthorized'/;

/** Every way the file breaks the rule; empty when it follows it. */
function ruleBreaks(file: string): string[] {
  const source = code(file);
  const out: string[] = [];
  const found = handlers(source);
  if (found.length === 0) out.push("no exported handler");
  for (const { method, text } of found) {
    const at = text.search(AUTH_CALL);
    if (at === -1) {
      out.push(`${method} does not authenticate`);
      continue;
    }
    const before = text.slice(0, at).match(BEFORE_AUTH);
    if (before) out.push(`${method} checks ${before[0]} before authenticating`);
  }
  if (source.indexOf("authRefusalResponse(") === -1) out.push("no authRefusalResponse");
  const dropping = source.match(CAUSE_DROPPING);
  if (dropping) out.push(`uses ${dropping[0]}`);
  const own = source.match(OWN_REFUSAL);
  if (own) out.push(`writes ${own[0]}`);
  return out;
}

/**
 * Every helper that identifies a user from a request, by the file that
 * defines it. A src/lib file that newly calls resolveRequestAuth must be
 * added here with the helpers it exports (R5), so an exception route cannot
 * start taking a user through a helper this probe does not know (R4).
 */
const USER_AUTH_HELPERS: Record<string, string[]> = {
  "lib/apiAuth.ts": [
    "resolveRequestAuth",
    "getAuthenticatedUserFromRequest",
    "getAuthenticatedUserIdFromRequest",
    "requireAdmin",
  ],
  "lib/plaidApiUtils.ts": ["authenticateWithCause"],
  "lib/householdRoute.ts": ["householdGate"],
  "lib/accountReauthRoute.ts": ["reauthRouteGate"],
};

const USER_AUTH_HELPER_NAMES = ([] as string[]).concat(
  ...Object.keys(USER_AUTH_HELPERS).map((f) => USER_AUTH_HELPERS[f])
);

/** One of those helpers called and awaited, which a listed violation's every handler does. */
const AWAITED_USER_AUTH = new RegExp(
  "\\bawait\\s+(" + USER_AUTH_HELPER_NAMES.join("|") + ")\\("
);

/** Any of those helpers, the refusal builder, or the auth server asked directly. */
const USER_AUTH = new RegExp(
  "\\b(" +
    USER_AUTH_HELPER_NAMES.concat(["authRefusalResponse"])
      .join("|") +
    ")\\b|\\.auth\\.getUser\\("
);

const GATES = Object.keys(ROUTES).filter((f) => ROUTES[f].kind === "gate");
const VIOLATIONS = Object.keys(ROUTES).filter((f) => ROUTES[f].kind === "known-violation");
const EXCEPTIONS = Object.keys(ROUTES).filter((f) => ROUTES[f].kind === "exception");

describe("every route file under src/app/api is classified", () => {
  it("R1: the table names exactly the route files there are", () => {
    const files = routeFiles();
    expect(files.length).toBeGreaterThan(0);
    const listed = Object.keys(ROUTES).sort();
    expect(
      files.filter((f) => listed.indexOf(f) === -1),
      `A new route file needs a row. ${RULE}`
    ).toEqual([]);
    expect(
      listed.filter((f) => files.indexOf(f) === -1),
      "A row names a route file that no longer exists; remove it."
    ).toEqual([]);
    for (const file of listed) {
      expect(ROUTES[file].reason.trim().length, file).toBeGreaterThan(0);
    }
  });
});

describe.each(GATES)("%s follows the rule", (file) => {
  it("R2: every handler authenticates before it checks a setting", () => {
    const found = handlers(code(file));
    expect(found.length, file).toBeGreaterThan(0);
    for (const { method, text } of found) {
      const at = text.search(AUTH_CALL);
      expect(at, `${file} ${method} must authenticate. ${RULE}`).toBeGreaterThan(-1);
      const before = text.slice(0, at);
      expect(
        before.match(BEFORE_AUTH),
        `${file} ${method} checks something before authenticating. ${RULE}`
      ).toBeNull();
    }
  });

  it("R3: refuses only through authRefusalResponse", () => {
    const source = code(file);
    expect(source, RULE).toContain("authRefusalResponse(");
    expect(source.match(CAUSE_DROPPING), `${file}: ${RULE}`).toBeNull();
    expect(source.match(OWN_REFUSAL), `${file}: ${RULE}`).toBeNull();
  });
});

describe.each(VIOLATIONS)("%s is listed as not following the rule", (file) => {
  it("R4: still breaks it, or its row would say gate", () => {
    expect(
      ruleBreaks(file).length,
      `${file} now follows the rule: change its row to gate.`
    ).toBeGreaterThan(0);
  });

  it("R6: every handler still takes the user from the request", () => {
    const found = handlers(code(file));
    expect(found.length, file).toBeGreaterThan(0);
    for (const { method, text } of found) {
      const call = text.match(AWAITED_USER_AUTH);
      expect(
        call && call[1],
        `${file} ${method} no longer awaits a helper that identifies the user. ${RULE}`
      ).not.toBeNull();
    }
  });
});

describe.each(EXCEPTIONS)("%s is listed as an exception", (file) => {
  it("R4: takes no user from the request, by any helper", () => {
    const found = code(file).match(USER_AUTH);
    expect(
      found && found[0],
      `${file} identifies a user from the request: it is not an exception. ${RULE}`
    ).toBeNull();
  });
});

describe("the helpers that identify a user from a request", () => {
  it("R5: every src/lib file calling resolveRequestAuth is listed with its helpers", () => {
    const allowed: Record<string, string> = {};
    Object.keys(USER_AUTH_HELPERS).forEach((file) => {
      allowed[file] = `exports ${USER_AUTH_HELPERS[file].join(", ")}`;
    });
    const libOnly = new Map<string, string>();
    codeBySourceFile().forEach((source, file) => {
      if (file.indexOf("lib/") === 0) libOnly.set(file, source);
    });
    expectAllowlistHolds(libOnly, {
      name: "resolveRequestAuth",
      pattern: /\bresolveRequestAuth\b/,
      allowed,
    });
  });

  it("R5: each listed helper is exported by the file it is listed under", () => {
    const sources = codeBySourceFile();
    Object.keys(USER_AUTH_HELPERS).forEach((file) => {
      const source = sources.get(file) || "";
      for (const name of USER_AUTH_HELPERS[file]) {
        expect(source, `${file} ${name}`).toMatch(
          new RegExp(`export\\s+(async\\s+)?function\\s+${name}\\b`)
        );
      }
    });
  });

  it("R5: every function apiAuth.ts exports is listed", () => {
    const source = codeBySourceFile().get("lib/apiAuth.ts") || "";
    const exported: string[] = [];
    const pattern = /export\s+(?:async\s+)?function\s+(\w+)/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source)) !== null) exported.push(match[1]);
    expect(exported.length).toBeGreaterThan(0);
    expect(exported.sort()).toEqual(USER_AUTH_HELPERS["lib/apiAuth.ts"].slice().sort());
  });
});
