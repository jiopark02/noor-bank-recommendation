import { describe, it, expect } from "vitest";
import { CONSENT_CODES, CONSENT_MESSAGES } from "@/lib/consentCopy";

/**
 * Every code and every user-facing string of accepting the legal documents,
 * verbatim. A changed word is a deliberate change made here too.
 *
 * Mutation that turns this red: any string in consentCopy.ts changed -> C1/C2
 */

describe("consent copy", () => {
  it("C1 the codes", () => {
    expect(CONSENT_CODES).toEqual({
      CONSENT_REQUIRED: "CONSENT_REQUIRED",
      CONSENT_UNAVAILABLE: "CONSENT_UNAVAILABLE",
      CONSENT_VERSION_MISMATCH: "CONSENT_VERSION_MISMATCH",
      CONSENT_INVALID: "CONSENT_INVALID",
      CONSENT_SAVE_FAILED: "CONSENT_SAVE_FAILED",
      ADMIN_UNCONFIGURED: "ADMIN_UNCONFIGURED",
      REQUEST_TOO_LARGE: "REQUEST_TOO_LARGE",
    });
  });

  it("C2 the API error messages", () => {
    expect(CONSENT_MESSAGES).toEqual({
      CONSENT_REQUIRED: "Please accept the Terms of Service and Privacy Policy to continue.",
      CONSENT_VERSION_MISMATCH:
        "Our Terms of Service or Privacy Policy changed while this page was open. Please reload the page and review them again.",
      CONSENT_SAVE_FAILED: "We couldn't record your acceptance. Please try again.",
    });
  });
});
