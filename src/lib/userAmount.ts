/**
 * The amounts of money a user enters about themselves (a tax answer, a
 * planned expense). Pure.
 */

/**
 * The largest amount, in cents: ten million dollars. The checks of
 * user_tax_answers and user_planned_expenses hold the same value.
 */
export const USER_AMOUNT_MAX_CENTS = 1_000_000_000;

/** Whether a value is an amount those tables accept: whole cents, 1 to the limit. */
export function isUserAmountCents(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= USER_AMOUNT_MAX_CENTS
  );
}
