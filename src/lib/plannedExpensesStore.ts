import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isPlannedExpense,
  isPlannedExpenseId,
  type PlannedExpense,
  type StoredPlannedExpense,
} from "@/lib/plannedExpenses";
import { readUserRows, rpcWord, type DbFailure } from "@/lib/userValuesDb";

/**
 * A user's planned expenses over a service-role client (table and functions
 * of 20261231120000_user_entered_values.sql; whether it is applied is live
 * state). Nothing calls this yet.
 *
 * Every function takes the user's id from its caller, which must have it from
 * the verified token. A value the table would refuse is answered "refused"
 * here and never sent: the database's own refusal would carry the row, label
 * and amount included, in its error.
 */

const REFUSED: DbFailure = { ok: false, code: "refused" };

const ADD_WORDS = ["added", "already_added", "id_conflict", "limit_reached"] as const;

function expenseArgs(userId: string, expense: PlannedExpense): Record<string, unknown> {
  return {
    p_user_id: userId,
    p_id: expense.id,
    p_label: expense.label,
    p_amount_cents: expense.amountCents,
    p_expense_date: expense.expenseDate,
    p_is_april_tax: expense.isAprilTax,
  };
}

/**
 * Adds one expense. Only "added" wrote a row. A repeated request for a row that
 * was changed since is "id_conflict", so it does not undo the change.
 */
export async function addPlannedExpense(
  client: Pick<SupabaseClient, "rpc">,
  userId: string,
  expense: PlannedExpense
): Promise<{ ok: true; word: (typeof ADD_WORDS)[number] } | DbFailure> {
  if (!isPlannedExpense(expense)) return REFUSED;
  return rpcWord(client, "user_planned_expense_add", expenseArgs(userId, expense), ADD_WORDS);
}

/**
 * Writes every field of one of the user's expenses but its id; the moment it
 * was added stays. Another user's id is "not_found".
 */
export async function updatePlannedExpense(
  client: Pick<SupabaseClient, "rpc">,
  userId: string,
  expense: PlannedExpense
): Promise<{ ok: true; word: "updated" | "not_found" } | DbFailure> {
  if (!isPlannedExpense(expense)) return REFUSED;
  return rpcWord(client, "user_planned_expense_update", expenseArgs(userId, expense), [
    "updated",
    "not_found",
  ]);
}

/** Deletes one of the user's expenses. Another user's id is "not_found". */
export async function deletePlannedExpense(
  client: Pick<SupabaseClient, "rpc">,
  userId: string,
  id: string
): Promise<{ ok: true; word: "deleted" | "not_found" } | DbFailure> {
  if (!isPlannedExpenseId(id)) return REFUSED;
  return rpcWord(client, "user_planned_expense_delete", { p_user_id: userId, p_id: id }, [
    "deleted",
    "not_found",
  ]);
}

function storedExpense(row: Record<string, unknown>): StoredPlannedExpense | null {
  const expense = {
    id: row.id,
    label: row.label,
    amountCents: row.amount_cents,
    expenseDate: row.expense_date,
    isAprilTax: row.is_april_tax,
  };
  const createdAt = row.created_at;
  if (!isPlannedExpense(expense)) return null;
  if (typeof createdAt !== "string" || createdAt === "") return null;
  return { ...expense, createdAt };
}

/** Every expense the user stored, by date. */
export async function readPlannedExpenses(
  client: Pick<SupabaseClient, "from">,
  userId: string
): Promise<{ ok: true; rows: StoredPlannedExpense[] } | DbFailure> {
  const read = await readUserRows(
    client,
    "user_planned_expenses",
    "id,label,amount_cents,expense_date,is_april_tax,created_at",
    userId,
    storedExpense
  );
  if (read.ok) read.rows.sort((a, b) => (a.expenseDate < b.expenseDate ? -1 : 1));
  return read;
}
