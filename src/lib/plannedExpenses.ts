import { isIsoDate } from "./financeEngine/dates";
import { isUserAmountCents } from "./userAmount";

/**
 * A large expense a user expects: its form. Pure. The table's checks hold the
 * same limits; the number of rows per user is held by the database function
 * that adds one.
 */

export const PLANNED_EXPENSE_LABEL_MAX = 80;

export type PlannedExpense = {
  /** Made by the application, so a repeated request leaves one row. */
  id: string;
  label: string;
  amountCents: number;
  expenseDate: string;
  isAprilTax: boolean;
};

export type StoredPlannedExpense = PlannedExpense & { createdAt: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isPlannedExpenseId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** Half of a surrogate pair without the other: not text PostgreSQL can store. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * Whether a value is a label: 1 to 80 characters, counted by code point as
 * PostgreSQL counts them, no control character, and not only spaces.
 */
export function isPlannedExpenseLabel(value: unknown): value is string {
  if (typeof value !== "string" || value.trim() === "") return false;
  if (LONE_SURROGATE.test(value)) return false;
  if (Array.from(value).length > PLANNED_EXPENSE_LABEL_MAX) return false;
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit < 0x20 || (unit >= 0x7f && unit <= 0x9f)) return false;
  }
  return true;
}

/** Whether every field is one the table accepts. */
export function isPlannedExpense(expense: {
  [K in keyof PlannedExpense]: unknown;
}): expense is PlannedExpense {
  return (
    isPlannedExpenseId(expense.id) &&
    isPlannedExpenseLabel(expense.label) &&
    isUserAmountCents(expense.amountCents) &&
    typeof expense.expenseDate === "string" &&
    isIsoDate(expense.expenseDate) &&
    typeof expense.isAprilTax === "boolean"
  );
}
