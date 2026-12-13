/**
 * The codes and the user-facing text of accepting the Terms of Service and the
 * Privacy Policy: the answers of POST /api/consent, the refusal a signed-in
 * request gets without a current acceptance, and the acceptance screen on
 * /survey. consentCopy.test.ts holds every string here verbatim.
 */

export const CONSENT_CODES = {
  CONSENT_REQUIRED: "CONSENT_REQUIRED",
  CONSENT_UNAVAILABLE: "CONSENT_UNAVAILABLE",
  CONSENT_VERSION_MISMATCH: "CONSENT_VERSION_MISMATCH",
  CONSENT_INVALID: "CONSENT_INVALID",
  CONSENT_SAVE_FAILED: "CONSENT_SAVE_FAILED",
  ADMIN_UNCONFIGURED: "ADMIN_UNCONFIGURED",
  REQUEST_TOO_LARGE: "REQUEST_TOO_LARGE",
} as const;

export const CONSENT_MESSAGES = {
  /** A signed-in request refused because the current versions are not accepted. */
  CONSENT_REQUIRED: "Please accept the Terms of Service and Privacy Policy to continue.",
  /** The submitted versions are not the ones the server knows as current. */
  CONSENT_VERSION_MISMATCH:
    "Our Terms of Service or Privacy Policy changed while this page was open. Please reload the page and review them again.",
  /** The acceptance could not be recorded, or its record could not be confirmed. */
  CONSENT_SAVE_FAILED: "We couldn't record your acceptance. Please try again.",
} as const;

/** The acceptance screen on /survey. */
export const CONSENT_PAGE_COPY = {
  /** Heading of the screen shown to a user who has answered the survey. */
  PANEL_TITLE: "Before you continue",
  PANEL_BODY:
    "Please review and accept our Terms of Service and Privacy Policy to keep using Noor.",
  AGREE_BUTTON: "Agree and continue",
  SAVING: "Saving...",
  /** Shown to every signed-in visitor of /survey, with the sign-out button. */
  LEAVE_NOTICE:
    "Don't want to continue? You can sign out. To delete your account or get a copy of your data, email privacy@noor.financial.",
  SIGN_OUT: "Sign out",
  /** The acceptance step alone could not read a session: no answer. */
  SESSION_UNAVAILABLE:
    "We couldn't confirm your sign-in just now. Please try again in a moment.",
  /** The acceptance step alone could not read a session: the answer was none. */
  SESSION_NONE:
    "We couldn't confirm your sign-in. Please reload the page and sign in if you're asked to.",
} as const;

/** What the screen shows for a failed POST /api/consent, from its body. */
export function consentFailureMessage(body: unknown): string {
  const code =
    body && typeof body === "object" ? (body as Record<string, unknown>).code : undefined;
  return code === CONSENT_CODES.CONSENT_VERSION_MISMATCH
    ? CONSENT_MESSAGES.CONSENT_VERSION_MISMATCH
    : CONSENT_MESSAGES.CONSENT_SAVE_FAILED;
}
