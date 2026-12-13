import { describe, it, expect } from "vitest";
import {
  CONSENT_CODES,
  CONSENT_MESSAGES,
  CONSENT_PAGE_COPY,
  consentFailureMessage,
} from "@/lib/consentCopy";

/**
 * Every code and every user-facing string of accepting the legal documents,
 * verbatim. A changed word is a deliberate change made here too.
 *
 * Mutations and the test each one turns red:
 *   any string in consentCopy.ts changed                   -> C1, C2, C3
 *   a version mismatch shown as the general failure, or the
 *   reverse                                                -> C4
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

  it("C3 the acceptance screen's text", () => {
    expect(CONSENT_PAGE_COPY).toEqual({
      PANEL_TITLE: "Before you continue",
      PANEL_BODY:
        "Please review and accept our Terms of Service and Privacy Policy to keep using Noor.",
      AGREE_BUTTON: "Agree and continue",
      SAVING: "Saving...",
      LEAVE_NOTICE:
        "Don't want to continue? You can sign out. To delete your account or get a copy of your data, email privacy@noor.financial.",
      SIGN_OUT: "Sign out",
      SESSION_UNAVAILABLE:
        "We couldn't confirm your sign-in just now. Please try again in a moment.",
      SESSION_NONE:
        "We couldn't confirm your sign-in. Please reload the page and sign in if you're asked to.",
    });
  });

  it("C4 a failed acceptance shows the mismatch text for a version mismatch, else the general one", () => {
    expect(consentFailureMessage({ code: "CONSENT_VERSION_MISMATCH" })).toBe(
      CONSENT_MESSAGES.CONSENT_VERSION_MISMATCH
    );
    for (const body of [null, "x", {}, { code: "CONSENT_SAVE_FAILED" }, { code: "CONSENT_REQUIRED" }]) {
      expect(consentFailureMessage(body), JSON.stringify(body)).toBe(
        CONSENT_MESSAGES.CONSENT_SAVE_FAILED
      );
    }
  });
});
