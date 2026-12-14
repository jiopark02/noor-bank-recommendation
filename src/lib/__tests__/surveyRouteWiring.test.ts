import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

/**
 * Source probe of POST /api/survey's wiring for the email signup step: the
 * route hands the work to checkSignupRequest and runSignupStepOne, passes the
 * real pause gate, and its adapters pass values through without deciding
 * anything. emailSignup.test.ts executes the decision itself; this file does
 * not execute the route.
 *
 * Mutations of route.ts and the tests each one turns red:
 *   R1  the gate passed as a constant (() => false)            -> W2
 *   R2  the gate function's body changed to return a constant  -> W2
 *   R3  generateLink arguments rebuilt in the adapter          -> W3
 *   R4  an Auth user updated or deleted, or created twice or
 *       confirmed (email_confirm)                              -> W4
 *   R5  the creation adapter rebuilding its arguments, or the
 *       mark dropped from it                                   -> W5
 *   R6  runSignupStepOne not run through after()               -> W1
 *   R7  the result status replaced with a constant             -> W1
 *   R8  users or survey_responses insert retargeted            -> W5
 *   R9  the duplicate-email lookup retargeted or its error lost -> W6
 *   R10 the stored-name lookup removed or moved after the update -> W7
 *   R11 a lookup error that does not return before any write  -> W7
 *   R12 decideNameUpdate bypassed                              -> W7
 *   R13 users inserted or upserted on the signed-in path       -> W7
 *   R14 the placeholder written as a literal in the route      -> W8
 *   R15 the signed-in response skipping firstNameForClient     -> W8
 *   R16 the signed-in path's start marker renamed or removed   -> W7
 *   R17 the signed-in empty-name refusal removed               -> W9
 *   R18 the refusal moved after the stored-name lookup, or not
 *       returning a 400 with the shared message                -> W9
 *   R19 the body names no longer sanitized before the branch   -> W10
 *   R20 the survey_responses read moved back after the users
 *       update, or a survey write moved ahead of it            -> W7
 *
 * Two masked views of the source are used, as in
 * syncProfileRouteWiring.test.ts: `code` has comments and string contents
 * blanked; `codeWithStrings` has only comments blanked. Whitespace is
 * collapsed in both.
 */

const ROUTE = fileURLToPath(
  new URL("../../app/api/survey/route.ts", import.meta.url)
);

/** Comments become spaces; with blankStrings, so do literal contents. */
function mask(src: string, blankStrings: boolean): string {
  const out = src.split("");
  const n = src.length;
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to && k < n; k++) {
      if (out[k] !== "\n" && out[k] !== "\r") out[k] = " ";
    }
  };
  let i = 0;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      const nl = src.indexOf("\n", i);
      const end = nl === -1 ? n : nl;
      blank(i, end);
      i = end;
      continue;
    }
    if (c === "/" && d === "*") {
      const close = src.indexOf("*/", i + 2);
      const end = close === -1 ? n : close + 2;
      blank(i, end);
      i = end;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < n && src[j] !== c) {
        if (src[j] === "\\") j++;
        j++;
      }
      if (blankStrings) blank(i + 1, j);
      i = j + 1;
      continue;
    }
    i++;
  }
  return out.join("");
}

const source = readFileSync(ROUTE, "utf8");
const code = mask(source, true).replace(/\s+/g, " ");
const codeWithStrings = mask(source, false).replace(/\s+/g, " ");

/** The text from `start` up to (not including) `end`; both must be present. */
function between(text: string, start: string, end: string): string {
  const from = text.indexOf(start);
  expect(from, `${start} must be present`).not.toBe(-1);
  const to = text.indexOf(end, from + start.length);
  expect(to, `${end} must follow ${start}`).not.toBe(-1);
  return text.slice(from, to);
}

/** The signup step's function, comments blanked, strings kept. */
const step = codeWithStrings.slice(
  codeWithStrings.indexOf("async function signupStepOne("),
  codeWithStrings.indexOf("export async function POST(")
);

describe("survey route wiring: email signup step", () => {
  it("W0 the signup step's function is present ahead of POST", () => {
    expect(codeWithStrings.indexOf("async function signupStepOne(")).toBeGreaterThan(-1);
    expect(step.length).toBeGreaterThan(0);
  });

  it("W1 without a verified id and without a header the step runs; its answer is checkSignupRequest's, and the work goes to after()", () => {
    const branch = between(code, "if (!authUserId) {", "const surveyData = await readJsonObjectBody");
    expect(branch).toMatch(
      /if \(!request\.headers\.get\( ?" *" ?\)\) \{ return await signupStepOne\(request\); \}/
    );
    expect(branch).toMatch(/return NextResponse\.json\(/);
    expect(step).toContain("const check = checkSignupRequest(surveyData, isSignupDisabled);");
    expect(step).toMatch(/after\(\(\) => runSignupStepOne\(email, \{/);
    expect(step).toMatch(
      /return NextResponse\.json\(check\.result\.body, \{ status: check\.result\.status \}\);\s*\}\s*$/
    );
    // Nothing is awaited between the check and the answer but the body read
    // and the per-network limit, which reads no part of the address.
    const beforeAfter = step.slice(0, step.indexOf("after(() =>"));
    expect(beforeAfter.split("await ").length - 1).toBe(2);
    const awaits = beforeAfter.split("await ").slice(1);
    expect(awaits[1].startsWith("preloginGate({")).toBe(true);
  });

  it("W2 passes the real SIGNUP_DISABLED gate", () => {
    expect(step).toContain("checkSignupRequest(surveyData, isSignupDisabled)");
    expect(step).not.toMatch(/checkSignupRequest\([^)]*\(\) =>/);
    expect(codeWithStrings).toMatch(
      /function isSignupDisabled\(\): boolean \{ return process\.env\.SIGNUP_DISABLED === "true"; \}/
    );
  });

  it("W3 the generateLink adapter passes its arguments through and reads only the token and the id", () => {
    const block = between(step, "generateSignupLink:", "createMarkedUser:");
    expect(block).toMatch(/async \( ?\{ email: address, password, data \} ?\) =>/);
    expect(block).toMatch(
      /\.auth\.admin\.generateLink\(\{ type: "signup", email: address, password, options: \{ data \}, \}\)/
    );
    expect(block).toMatch(
      /return \{ userId: link\?\.user\?\.id \?\? null, hashedToken: link\?\.properties\?\.hashed_token \?\? null, error, \}/
    );
    expect(code).not.toMatch(/\baction_link\b/);
    expect(code).not.toMatch(/\bemail_confirm\b/);
    // user_metadata is only read, in the Auth read adapter, to be passed back
    // unchanged; nothing in the route builds it.
    expect(code.split("user_metadata").length - 1).toBe(1);
    expect(codeWithStrings).toContain("userMetadata: user.user_metadata ?? {},");
  });

  it("W12 the Auth read adapter is getUserById, reads four fields, and turns not-found into no user", () => {
    const block = between(step, "getAuthUser:", "generateSignupLink:");
    expect(block).toMatch(/async \( ?userId ?\) =>/);
    expect(block).toMatch(
      /const \{ data, error \} = await supabaseAdmin\.auth\.admin\.getUserById\( ?userId ?\);/
    );
    expect(block).toContain('(error as { code?: unknown }).code === "user_not_found"');
    expect(block).toContain("(error as { status?: unknown }).status === 404");
    expect(block).toMatch(/return missing \? \{ user: null, error: null \} : \{ user: null, error \};/);
    expect(block).toMatch(
      /user: \{ email: user\.email \?\? null, emailConfirmed: Boolean\(user\.email_confirmed_at\), appMetadata: user\.app_metadata \?\? \{\}, userMetadata: user\.user_metadata \?\? \{\}, \}, error: null,/
    );
    expect(block).not.toMatch(/generateLink|\.(insert|upsert|update|delete)\(/);
  });

  it("W4 the route creates Auth users in one place, unconfirmed, and never updates or deletes one", () => {
    expect(code.split("createUser(").length - 1).toBe(1);
    expect(code).not.toMatch(/\bupdateUserById\b/);
    expect(code).not.toMatch(/\bdeleteUser\b/);
    expect(code).not.toMatch(/\bemail_confirm\b/);
  });

  it("W5 the step writes no table; its one Auth write is the creation, carrying the mark with that key only", () => {
    expect(step).not.toMatch(/\.from\(/);
    const block = between(step, "createMarkedUser:", "claimConfirmationSend:");
    expect(block).toMatch(/async \( ?\{ email: address, password \} ?\) =>/);
    expect(block).toMatch(
      /const \{ data: created, error \} = await supabaseAdmin\.auth\.admin\.createUser\(\{ email: address, password, app_metadata: \{ password_unset: true \}, \}\); return \{ userId: created\?\.user\?\.id \?\? null, error \};/
    );
  });

  it("W6 the address lookup is the lookup module over the service-role rpc; users is never read by email", () => {
    const block = between(step, "lookup:", "getAuthUser:");
    expect(block).toContain(
      "lookupAuthUserByEmail((fn, args) => supabaseAdmin.rpc(fn, args), address)"
    );
    expect(codeWithStrings).not.toMatch(/\.eq\("email"/);
  });

  it("W11 the claim and the senders are the shared helpers; the link base is NEXT_PUBLIC_APP_URL", () => {
    const block = between(step, "claimConfirmationSend:", "appUrl,");
    expect(block).toContain(
      "claimConfirmationSend((fn, args) => supabaseAdmin.rpc(fn, args), userId)"
    );
    expect(block).toContain("sendConfirmationEmail: sendSignupConfirmationEmail,");
    expect(block).toContain(
      "sendAccountExistsEmail: (address) => sendAccountExistsEmail(address, appUrl),"
    );
    expect(block).toContain("randomPassword: generatePlaceholderPassword,");
    expect(step).toContain(
      'const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://noor.financial";'
    );
    expect(codeWithStrings).not.toContain("sendWelcomeEmail");
  });
});

describe("survey route wiring: signed-in names", () => {
  const signedIn = codeWithStrings.slice(
    codeWithStrings.indexOf("const userId = authUserId;")
  );

  it("W7 reads the stored names, stops on a failed read, and writes only what decideNameUpdate returns", () => {
    expect(codeWithStrings).toContain("const userId = authUserId;");
    const lookup = signedIn.search(
      /\.from\("users"\) ?\.select\("first_name, last_name"\) ?\.eq\("id", ?userId ?\) ?\.maybeSingle\(\)/
    );
    const stop = signedIn.indexOf("if (lookupError) {");
    const update = signedIn.indexOf(".update(profileUpdate)");
    // The survey row is READ before the users update (the money check needs
    // to know whether a row exists) and WRITTEN after it.
    const surveyRead = signedIn.indexOf('.from("survey_responses")');
    const surveyUpdate = signedIn.indexOf(".update(surveyUpdate)");
    const surveyInsert = signedIn.indexOf(".insert(surveyRow)");
    expect(lookup).toBeGreaterThan(-1);
    expect(stop).toBeGreaterThan(lookup);
    expect(update).toBeGreaterThan(stop);
    expect(surveyRead).toBeGreaterThan(-1);
    expect(surveyRead).toBeLessThan(update);
    expect(surveyUpdate).toBeGreaterThan(update);
    expect(surveyInsert).toBeGreaterThan(update);

    const stopBlock = between(signedIn, "if (lookupError) {", "const profileUpdate");
    expect(stopBlock).toMatch(/return NextResponse\.json\(/);

    expect(signedIn).toMatch(
      /const profileUpdate: Record<string, unknown> = \{ updated_at: now, \.\.\.\(decideNameUpdate\( ?storedNames, ?firstName ?\) \?\? \{\}\), \};/
    );
    expect(signedIn).not.toMatch(/profileUpdate\.(first_name|last_name) =/);
    expect(signedIn).not.toMatch(/\.from\("users"\)[^;]*\.(insert|upsert)\(/);
  });

  it("W8 the placeholder comes from the shared constant, never a literal", () => {
    expect(codeWithStrings).not.toMatch(/"User"|'User'|`User`/);
    expect(codeWithStrings).toMatch(
      /import \{ DEFAULT_FIRST_NAME, firstNameForClient \} from "@\/lib\/defaultFirstName";/
    );
    expect(signedIn).toMatch(
      /firstName: firstNameForClient\( ?firstName \|\| DEFAULT_FIRST_NAME ?\),/
    );
  });

  it("W9 an empty first name is refused with 400 before the stored names are read", () => {
    const refusal = signedIn.indexOf("if (!firstName) {");
    const lookup = signedIn.search(/\.select\("first_name, last_name"\)/);
    expect(refusal).toBeGreaterThan(-1);
    expect(lookup).toBeGreaterThan(refusal);

    const block = between(signedIn, "if (!firstName) {", "const { data: storedNames");
    expect(block).toMatch(
      /return NextResponse\.json\( ?\{ success: false, message: NAME_REQUIRED_MESSAGE \}, ?\{ status: 400 \} ?\);/
    );
    expect(codeWithStrings).toMatch(
      /import \{[^}]*\bNAME_REQUIRED_MESSAGE\b[^}]*\} from "@\/lib\/emailSignup";/
    );
  });

  it("W10 the signed-in path sanitizes the first name before any read, and reads no last name", () => {
    const sanitized = codeWithStrings.indexOf(
      "const firstName = sanitizeNameField(surveyData.first_name) || null;"
    );
    const firstRead = codeWithStrings.indexOf("const { data: existingSurvey");
    expect(sanitized).toBeGreaterThan(-1);
    expect(firstRead).toBeGreaterThan(sanitized);
    expect(code).not.toMatch(/surveyData\.last_name/);
    // The signup step reads no name at all.
    expect(step).not.toMatch(/first_name|last_name|sanitizeNameField/);
  });
});
