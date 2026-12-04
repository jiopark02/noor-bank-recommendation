/**
 * What the survey page shows for a failed POST /api/survey. Browser-safe: no
 * Supabase client is imported here. surveySubmitOutcome.test.ts runs it.
 */

/** Shown when a failure body carries no message of its own. */
export const DEFAULT_SUBMIT_FAILURE_MESSAGE =
  "Failed to create account. Please try again.";

/** The message a failed submit shows: the body's own, else the default. */
export function surveyFailureMessage(result: unknown): string {
  const body =
    result && typeof result === "object"
      ? (result as Record<string, unknown>)
      : {};
  return typeof body.message === "string" && body.message
    ? body.message
    : DEFAULT_SUBMIT_FAILURE_MESSAGE;
}
