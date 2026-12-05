import { describe, it, expect } from "vitest";
import {
  surveyFailureMessage,
  DEFAULT_SUBMIT_FAILURE_MESSAGE,
} from "../surveySubmitOutcome";

/**
 * The survey page's handling of a failed POST /api/survey answer, executed.
 *
 * Mutations of surveySubmitOutcome.ts and the tests each one turns red:
 *   the body message or the default not used                 -> A3, A4
 */

describe("surveyFailureMessage", () => {
  it("A3 a failure shows its message", () => {
    expect(
      surveyFailureMessage({ success: false, code: "INVALID_MONTHLY_AMOUNT", message: "enter an amount" })
    ).toBe("enter an amount");
  });

  it("A4 a failure without a message shows the default", () => {
    expect(surveyFailureMessage({ success: false })).toBe(DEFAULT_SUBMIT_FAILURE_MESSAGE);
    expect(surveyFailureMessage(null)).toBe(DEFAULT_SUBMIT_FAILURE_MESSAGE);
    expect(surveyFailureMessage({ success: false, message: "" })).toBe(
      DEFAULT_SUBMIT_FAILURE_MESSAGE
    );
  });
});
