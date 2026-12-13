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
