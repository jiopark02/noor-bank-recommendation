import { NextRequest, NextResponse, after } from "next/server";
import { createAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase";
import { v4 as uuidv4 } from "uuid";
import { sendAccountExistsEmail, sendSignupConfirmationEmail } from "@/lib/email";
import { claimConfirmationSend } from "@/lib/confirmationSendLimit";
import { sanitizeNameField } from "@/lib/validation";
import { resolveRequestAuth } from "@/lib/apiAuth";
import { consentRefusal } from "@/lib/requestAuthRefusal";
import { toLogSafeError } from "@/lib/logSafeError";
import {
  checkSignupRequest,
  NAME_REQUIRED_MESSAGE,
  runSignupStepOne,
} from "@/lib/emailSignup";
import { lookupAuthUserByEmail } from "@/lib/authUserLookup";
import { generatePlaceholderPassword } from "@/lib/resendConfirmation";
import { decideNameUpdate } from "@/lib/surveyNameUpdate";
import { DEFAULT_FIRST_NAME, firstNameForClient } from "@/lib/defaultFirstName";
import { checkSurveyMoney } from "@/lib/surveyMoney";
import { INVALID_MONTHLY_AMOUNT } from "@/lib/signupCodes";
import { readRequestJsonWithByteLimit } from "@/lib/boundedRequestJson";
import { preloginGate } from "@/lib/preloginRateLimit";

// Temporary signup pause (fail-open). Gates ONLY the unauthenticated
// email signup path below; the authenticated profile-completion path is
// never affected. Blocks only when SIGNUP_DISABLED
// is exactly "true" — any other value, including unset, leaves signup open, so
// forgetting to remove the variable on resume can never silently close signups.
// This is a temporary launch-gating measure, not a permanent gate.
function isSignupDisabled(): boolean {
  return process.env.SIGNUP_DISABLED === "true";
}

const INVALID_BODY_MESSAGE = "Request body must be a JSON object.";

// The signup form sends an email address only, and the signed-in form a name,
// an address and three short answers, all well under this. A larger body is
// refused before it is parsed.
const SURVEY_MAX_BODY_BYTES = 8192;

// The request body as a plain JSON object; "too_large" for a body over the
// byte limit; or null for anything else: a body that does not parse, JSON
// null, an array, or any other JSON value. Nothing about the failure is
// logged — a parse error's message can quote the input.
async function readJsonObjectBody(
  request: NextRequest
): Promise<Record<string, unknown> | "too_large" | null> {
  const read = await readRequestJsonWithByteLimit(request, SURVEY_MAX_BODY_BYTES);
  if (read.kind === "too_large") {
    return "too_large";
  }
  const parsed = read.value;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

const INVALID_CREDIT_HISTORY_MESSAGE =
  "has_us_credit_history must be true, false or null.";

// The signed-in path's answers. That path never creates an account, so
// neither says one was created; a failure carries no user id.
const SURVEY_SAVED_MESSAGE = "Your answers were saved.";
const SURVEY_SAVE_FAILED_MESSAGE = "We couldn't save your answers. Please try again.";

function surveySaveFailed(): NextResponse {
  return NextResponse.json(
    { success: false, message: SURVEY_SAVE_FAILED_MESSAGE },
    { status: 500 }
  );
}

// Without the service-role key the admin client cannot be built. That is a
// fault of the deployment, not of the request, so it is a 503 whose body
// names no configuration: the same answer the confirmation resend gives.
function adminUnconfigured(): NextResponse {
  return NextResponse.json(
    { success: false, code: "ADMIN_UNCONFIGURED", message: "Please try again later." },
    { status: 503 }
  );
}

// A write followed by .select("id") answers with the rows it changed. Only a
// non-empty array confirms that a row was changed: an empty array is zero
// rows, and anything that is not an array did not answer the question.
function isConfirmedRow(data: unknown): boolean {
  return Array.isArray(data) && data.length > 0;
}

// The survey_responses row mapping, used by the signed-in path for a first
// submit. The unauthenticated signup path writes no survey row.
//
// Only the monthly money answers and the credit-history answer are taken from
// the body; every other body key is ignored. Columns this object does not
// name are not sent with the insert, so a new row gets whatever the table
// itself supplies for them.
function buildSurveyRow(
  userId: string,
  surveyData: Record<string, unknown>,
  now: string
): Record<string, unknown> {
  return {
    id: uuidv4(),
    user_id: userId,
    has_us_credit_history: surveyData.has_us_credit_history ?? null,
    monthly_income: surveyData.monthly_income ?? null,
    expected_monthly_spending:
      surveyData.expected_monthly_spending ??
      surveyData.monthly_budget ??
      null,
    monthly_budget: surveyData.monthly_budget ?? null,
    onboarding_completed: true,
    created_at: now,
    updated_at: now,
  };
}

// Which request-body key(s) each survey_responses column is derived from.
// An UPDATE must be keyed on the ORIGINATING BODY KEY rather than the column
// name, because the two are not interchangeable: `expected_monthly_spending`
// is fed by either of two keys (and today's client sends only the second one),
// and `monthly_budget` feeds two columns. Testing surveyData[column] instead
// would silently drop those. A column absent from this map is never updated.
const UPDATABLE_COLUMN_SOURCE_KEYS: Record<string, string[]> = {
  has_us_credit_history: ["has_us_credit_history"],
  monthly_income: ["monthly_income"],
  expected_monthly_spending: ["expected_monthly_spending", "monthly_budget"],
  monthly_budget: ["monthly_budget"],
};

// Written on every re-submit regardless of what the body contains: reaching
// this route means the survey was completed, and updated_at is set explicitly
// because whether a DB trigger maintains it is not verifiable from this repo.
const ALWAYS_UPDATED_COLUMNS = ["onboarding_completed", "updated_at"];

// Build the UPDATE payload by inclusion rather than by deletion, so a column is
// written only when the caller actually sent something that feeds it. Presence
// of the KEY decides, never the value: that keeps "sent null" (clear this
// field) distinct from "omitted" (leave it alone), which a null-filter cannot
// do. POST refuses any body that is not a plain JSON object before this runs.
// The immutable columns (id, created_at, user_id) are excluded by construction
// — they appear in neither list.
function buildSurveyUpdate(
  surveyRow: Record<string, unknown>,
  surveyData: unknown
): Record<string, unknown> {
  const update: Record<string, unknown> = {};

  ALWAYS_UPDATED_COLUMNS.forEach((column) => {
    update[column] = surveyRow[column];
  });

  Object.keys(UPDATABLE_COLUMN_SOURCE_KEYS).forEach((column) => {
    const wasSent = UPDATABLE_COLUMN_SOURCE_KEYS[column].some((key) =>
      Object.prototype.hasOwnProperty.call(surveyData, key)
    );
    if (wasSent) {
      update[column] = surveyRow[column];
    }
  });

  return update;
}

const AUTH_REQUIRED_MESSAGE =
  "We couldn't verify your sign-in for this request. Please reload the page and try again.";

// The first step of an email signup: an address, nothing else. Everything
// decided before the answer is here; everything else runs after it
// (runSignupStepOne, emailSignup.ts), so the answer is the same 200 whether
// the address is new, unconfirmed or confirmed.
async function signupStepOne(request: NextRequest): Promise<NextResponse> {
  // A body over the byte limit is 413 and a body that is not a plain JSON
  // object is 400, each with no database read or write and nothing logged.
  const surveyData = await readJsonObjectBody(request);
  if (surveyData === "too_large") {
    return NextResponse.json(
      { success: false, message: "Request is too large" },
      { status: 413 }
    );
  }
  if (!surveyData) {
    return NextResponse.json(
      { success: false, message: INVALID_BODY_MESSAGE },
      { status: 400 }
    );
  }

  // The pause gate, then the address. Only `email` is read from the body.
  const check = checkSignupRequest(surveyData, isSignupDisabled);
  if (check.kind === "respond") {
    return NextResponse.json(check.result.body, { status: check.result.status });
  }

  // A deployment fault, the same for every address.
  if (!isSupabaseAdminConfigured()) {
    return adminUnconfigured();
  }

  const supabaseAdmin = createAdminClient();

  // The per-network limit, after the format check so a mistyped address is
  // not counted. Its key holds no part of the address, so the answer still
  // does not depend on which address was sent.
  const limited = await preloginGate({
    rpc: (fn, args) => supabaseAdmin.rpc(fn, args),
    bucket: "signup",
    headers: request.headers,
    mode: process.env.PRELOGIN_IP_LIMIT_MODE,
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  });
  if (limited) {
    return NextResponse.json(limited.body, { status: limited.status });
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://noor.financial";
  const email = check.email;

  after(() =>
    runSignupStepOne(email, {
      lookup: (address) =>
        lookupAuthUserByEmail((fn, args) => supabaseAdmin.rpc(fn, args), address),

      // Read-only. A user that does not exist is "no user", not an error.
      getAuthUser: async (userId) => {
        const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId);
        if (error) {
          const missing =
            (error as { code?: unknown }).code === "user_not_found" ||
            (error as { status?: unknown }).status === 404;
          return missing ? { user: null, error: null } : { user: null, error };
        }
        const user = data?.user;
        if (!user) return { user: null, error: null };
        return {
          user: {
            email: user.email ?? null,
            emailConfirmed: Boolean(user.email_confirmed_at),
            appMetadata: user.app_metadata ?? {},
            userMetadata: user.user_metadata ?? {},
          },
          error: null,
        };
      },

      // Returns an existing unconfirmed user with a new token. Only the hashed
      // token and the user id are read; the action link is not.
      generateSignupLink: async ({ email: address, password, data }) => {
        const { data: link, error } = await supabaseAdmin.auth.admin.generateLink({
          type: "signup",
          email: address,
          password,
          options: { data },
        });
        return {
          userId: link?.user?.id ?? null,
          hashedToken: link?.properties?.hashed_token ?? null,
          error,
        };
      },

      // Creates the user and its first-password mark in one call. Without
      // email_confirm the user stays unconfirmed, and the admin API sends no
      // email of its own. Only the id is read.
      createMarkedUser: async ({ email: address, password }) => {
        const { data: created, error } = await supabaseAdmin.auth.admin.createUser({
          email: address,
          password,
          app_metadata: { password_unset: true },
        });
        return { userId: created?.user?.id ?? null, error };
      },

      claimConfirmationSend: (userId) =>
        claimConfirmationSend((fn, args) => supabaseAdmin.rpc(fn, args), userId),

      sendConfirmationEmail: sendSignupConfirmationEmail,
      sendAccountExistsEmail: (address) => sendAccountExistsEmail(address, appUrl),
      randomPassword: generatePlaceholderPassword,
      appUrl,
    })
  );

  return NextResponse.json(check.result.body, { status: check.result.status });
}

export async function POST(request: NextRequest) {
  try {
    // A verified Bearer token: the signed-in path. No Authorization header at
    // all: the first step of an email signup. A header that does not verify
    // is 401; it is never answered as a signup. Without a header the check
    // returns at once, so the signup step waits on nothing that depends on
    // the address. Header-only read; does not consume the JSON body.
    // A valid token whose user has not accepted the current legal documents
    // is refused by consentRefusal: the answers are saved only after the
    // acceptance is recorded (POST /api/consent). An acceptance that could
    // not be read is logged as one fixed line.
    const auth = await resolveRequestAuth(request);
    const authUserId = auth.ok ? auth.user.id : null;
    if (!authUserId) {
      if (!request.headers.get("authorization")) {
        return await signupStepOne(request);
      }
      const consent = auth.ok ? null : consentRefusal(auth.cause);
      if (consent) {
        if (!auth.ok && auth.cause === "consent_unavailable") {
          // A fixed line: nothing from the request reaches it.
          console.warn("[survey] route=auth outcome=consent_unavailable");
        }
        return NextResponse.json(
          { success: false, message: consent.body.error, code: consent.body.code },
          { status: consent.status }
        );
      }
      return NextResponse.json(
        { success: false, message: AUTH_REQUIRED_MESSAGE, code: "AUTH_REQUIRED" },
        { status: 401 }
      );
    }

    // A body over the byte limit is 413 and a body that is not a plain JSON
    // object is 400, each with no database read or write and nothing logged.
    const surveyData = await readJsonObjectBody(request);
    if (surveyData === "too_large") {
      return NextResponse.json(
        { success: false, message: "Request is too large" },
        { status: 413 }
      );
    }
    if (!surveyData) {
      return NextResponse.json(
        { success: false, message: INVALID_BODY_MESSAGE },
        { status: 400 }
      );
    }

    // The credit-history answer is stored in a boolean column. When the key
    // is present it must be true, false or null (null clears the stored
    // answer on a re-submit); anything else is 400 here, before any row is
    // written. An absent key is not an error.
    if (
      Object.prototype.hasOwnProperty.call(surveyData, "has_us_credit_history") &&
      surveyData.has_us_credit_history !== true &&
      surveyData.has_us_credit_history !== false &&
      surveyData.has_us_credit_history !== null
    ) {
      return NextResponse.json(
        { success: false, message: INVALID_CREDIT_HISTORY_MESSAGE },
        { status: 400 }
      );
    }

    if (!isSupabaseAdminConfigured()) {
      return adminUnconfigured();
    }

    const supabaseAdmin = createAdminClient();
    const now = new Date().toISOString();
    const firstName = sanitizeNameField(surveyData.first_name) || null;

    // ---- AUTHENTICATED PATH (profile completion) ----
    // Reached after an OAuth sign-in and after an email signup's
    // confirmation. Identity comes ONLY from the verified token. Any body
    // id/email/password is ignored. No auth user is created and no password
    // is read; an email signup's first password goes to
    // /api/auth/set-password.
    const userId = authUserId;

    // A first name that is empty after sanitizing is refused before anything
    // is read or written.
    if (!firstName) {
      return NextResponse.json(
        { success: false, message: NAME_REQUIRED_MESSAGE },
        { status: 400 }
      );
    }

    // Whether a survey row already exists decides how the monthly money
    // answers are checked (and, below, whether the row is updated or
    // inserted), so it is read before anything is written. A refused amount
    // then stops the request with no write at all. A failed read also stops
    // it before any write: reading the error as "no row" would insert where
    // an update was due.
    const { data: existingSurvey, error: surveyLookupError } = await supabaseAdmin
      .from("survey_responses")
      .select("id")
      .eq("user_id", userId)
      .maybeSingle();

    if (surveyLookupError) {
      console.error(
        "Survey lookup error (authenticated survey):",
        toLogSafeError(surveyLookupError)
      );
      return surveySaveFailed();
    }

    const money = checkSurveyMoney(
      surveyData,
      existingSurvey ? "update" : "insert"
    );
    if (!money.ok) {
      return NextResponse.json(
        { success: false, message: money.message, code: INVALID_MONTHLY_AMOUNT },
        { status: 400 }
      );
    }

    // Update the existing users row (sync-profile created it on /auth/callback
    // or after a password sign-in),
    // respecting it: never touch created_at/email. The names are written only
    // when the submitted first name differs from the stored one, as a pair
    // (see decideNameUpdate). The stored names are read first; a failed read
    // stops here rather than guessing, and nothing is written.
    const { data: storedNames, error: lookupError } = await supabaseAdmin
      .from("users")
      .select("first_name, last_name")
      .eq("id", userId)
      .maybeSingle();

    if (lookupError) {
      console.error(
        "Profile name lookup error (authenticated survey):",
        toLogSafeError(lookupError)
      );
      return NextResponse.json(
        { success: false, message: "Failed to update user profile record" },
        { status: 500 }
      );
    }

    const profileUpdate: Record<string, unknown> = {
      updated_at: now,
      ...(decideNameUpdate(storedNames, firstName) ?? {}),
    };

    const { data: updatedProfile, error: profileUpdateError } = await supabaseAdmin
      .from("users")
      .update(profileUpdate)
      .eq("id", userId)
      .select("id");

    if (profileUpdateError) {
      console.error(
        "Profile update error (authenticated survey):",
        toLogSafeError(profileUpdateError)
      );
      return NextResponse.json(
        { success: false, message: "Failed to update user profile record" },
        { status: 500 }
      );
    }

    // An update that changed no users row (or whose answer did not say) means
    // there is no profile row for this id to attach the survey to, so the
    // survey row is not written.
    if (!isConfirmedRow(updatedProfile)) {
      console.error("Profile update not confirmed (authenticated survey)");
      return NextResponse.json(
        { success: false, message: "Failed to update user profile record" },
        { status: 500 }
      );
    }

    // ---- survey_responses write ----
    // Must be idempotent: a signed-in user can revisit /survey and re-submit,
    // and survey_responses.user_id is UNIQUE (survey_responses_user_id_key), so
    // a second insert would 500. If a row already exists we UPDATE it in place
    // (treat re-submit as editing the answers); otherwise we insert. We do NOT
    // use upsert(onConflict): the payload carries a fresh id/created_at that
    // would clobber the existing row's id/created_at on conflict. The UNIQUE
    // index still guards against a concurrent double-submit (the losing insert
    // errors explicitly).
    const surveyRow = buildSurveyRow(userId, surveyData, now);

    let surveyWriteError: { message?: string } | null = null;
    let surveyUpdateUnconfirmed = false;

    // existingSurvey was read before the users update, above.
    if (existingSurvey) {
      // Update only the mapped columns the request actually carries. Writing
      // all of them would blank every answer the caller omitted.
      const surveyUpdate = buildSurveyUpdate(surveyRow, surveyData);

      const { data: updatedSurvey, error } = await supabaseAdmin
        .from("survey_responses")
        .update(surveyUpdate)
        .eq("user_id", userId)
        .select("id");
      surveyWriteError = error;
      // The row was read above, but an update that changed no row saved
      // nothing (the row went away in between, or the answer did not say).
      surveyUpdateUnconfirmed = !error && !isConfirmedRow(updatedSurvey);
    } else {
      const { error } = await supabaseAdmin
        .from("survey_responses")
        .insert(surveyRow);
      surveyWriteError = error;
    }

    // A survey write that fails after the users update leaves that update in
    // place; re-submitting the form repeats both writes.
    if (surveyWriteError) {
      console.error("Survey write error:", toLogSafeError(surveyWriteError));
      return surveySaveFailed();
    }
    if (surveyUpdateUnconfirmed) {
      console.error("Survey update not confirmed (authenticated survey)");
      return surveySaveFailed();
    }

    return NextResponse.json({
      success: true,
      userId,
      // The first name only: no other body value is echoed back.
      profile: {
        firstName: firstNameForClient(firstName || DEFAULT_FIRST_NAME),
      },
      message: SURVEY_SAVED_MESSAGE,
    });
  } catch (error) {
    console.error("Survey API error:", toLogSafeError(error));
    return NextResponse.json(
      { success: false, message: "Something went wrong. Please try again." },
      { status: 500 }
    );
  }
}
