import type { SupabaseClient } from "@supabase/supabase-js";
import { isIsoDate } from "@/lib/financeEngine/dates";
import type { UserToday } from "@/lib/plaidEngineAdapter";
import {
  isAnswerOfKind,
  isTaxAnswer,
  type StoredTaxAnswer,
  type TaxAnswer,
  type TaxChoice,
  type TaxKind,
} from "@/lib/taxAnswer";
import { isTaxDeadline } from "@/lib/taxDeadlines";
import { isTaxQuestionKind, type TaxQuestionKind } from "@/lib/taxQuestion";
import { readUserRows, rpcWord, type DbFailure } from "@/lib/userValuesDb";

/**
 * A user's tax answers, and the days the user was asked, over a service-role
 * client (tables and functions of 20261231120000_user_entered_values.sql;
 * whether it is applied is live state).
 *
 * Every function takes the user's id from its caller, which has it from the
 * verified token. A value the tables would refuse is answered "refused" here
 * and never sent: the database's own refusal would carry the row in its error.
 */

const REFUSED: DbFailure = { ok: false, code: "refused" };

function answerArgs(userId: string, answer: TaxAnswer): Record<string, unknown> {
  return {
    p_user_id: userId,
    p_due_date: answer.dueDate,
    p_kind: answer.kind,
    p_choice: answer.choice,
    p_amount_cents: answer.amountCents,
  };
}

/**
 * Stores the answer, replacing an earlier one of the same deadline and kind.
 * "saved" gives it a new moment and removes a confirmation; "unchanged" wrote
 * nothing, because the same answer was already stored. "unsure" is always
 * "saved" again.
 */
export async function saveTaxAnswer(
  client: Pick<SupabaseClient, "rpc">,
  userId: string,
  answer: TaxAnswer
): Promise<{ ok: true; word: "saved" | "unchanged" } | DbFailure> {
  if (!isTaxAnswer(answer)) return REFUSED;
  return rpcWord(client, "user_tax_answer_save", answerArgs(userId, answer), [
    "saved",
    "unchanged",
  ]);
}

const CONFIRM_WORDS = ["confirmed", "already_confirmed", "changed", "missing"] as const;

/**
 * Records that the user confirmed an answer. `shown` is the answer the user
 * was shown, not one read again here: when the stored one differs by now, the
 * answer is "changed" and nothing is written. Only "confirmed" wrote. Nothing
 * calls this yet.
 */
export async function confirmTaxAnswer(
  client: Pick<SupabaseClient, "rpc">,
  userId: string,
  shown: TaxAnswer
): Promise<{ ok: true; word: (typeof CONFIRM_WORDS)[number] } | DbFailure> {
  if (!isTaxAnswer(shown)) return REFUSED;
  return rpcWord(
    client,
    "user_tax_answer_confirm",
    answerArgs(userId, shown),
    CONFIRM_WORDS
  );
}

function storedAnswer(row: Record<string, unknown>): StoredTaxAnswer | null {
  const { due_date, kind, choice, amount_cents, answered_at, confirmed_at } = row;
  // A deadline no longer listed is still the user's answer.
  if (typeof due_date !== "string" || !isIsoDate(due_date)) return null;
  if (!isAnswerOfKind(kind, choice, amount_cents)) return null;
  if (typeof answered_at !== "string" || answered_at === "") return null;
  if (confirmed_at !== null && (typeof confirmed_at !== "string" || confirmed_at === "")) {
    return null;
  }
  return {
    dueDate: due_date,
    kind: kind as TaxKind,
    choice: choice as TaxChoice,
    amountCents: amount_cents as number | null,
    answeredAt: answered_at,
    confirmedAt: confirmed_at,
  };
}

/** Every answer the user stored, of both kinds, by deadline. */
export async function readTaxAnswers(
  client: Pick<SupabaseClient, "from">,
  userId: string
): Promise<{ ok: true; rows: StoredTaxAnswer[] } | DbFailure> {
  const read = await readUserRows(
    client,
    "user_tax_answers",
    "due_date,kind,choice,amount_cents,answered_at,confirmed_at",
    userId,
    storedAnswer
  );
  if (read.ok) read.rows.sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1));
  return read;
}

/**
 * Records that the user was asked one kind of question about a deadline today.
 * Each kind has its own row for a day. The day comes from
 * the server's own reading of the user's calendar (resolveToday), so this
 * takes that answer and not a date: a date a browser sent does not fit.
 */
export async function addTaxQuestionDay(
  client: Pick<SupabaseClient, "rpc">,
  userId: string,
  dueDate: string,
  questionKind: TaxQuestionKind,
  userToday: UserToday
): Promise<{ ok: true; word: "added" | "already_added" } | DbFailure> {
  if (!isTaxDeadline(dueDate) || !isTaxQuestionKind(questionKind)) return REFUSED;
  if (!isIsoDate(userToday.today)) return REFUSED;
  return rpcWord(
    client,
    "user_tax_question_day_add",
    {
      p_user_id: userId,
      p_due_date: dueDate,
      p_kind: questionKind,
      p_asked_on: userToday.today,
    },
    ["added", "already_added"]
  );
}

export type TaxQuestionDay = {
  dueDate: string;
  questionKind: TaxQuestionKind;
  askedOn: string;
};

/** Every day the user was asked, each kind of question on its own, in order of day. */
export async function readTaxQuestionDays(
  client: Pick<SupabaseClient, "from">,
  userId: string
): Promise<{ ok: true; rows: TaxQuestionDay[] } | DbFailure> {
  const read = await readUserRows<TaxQuestionDay>(
    client,
    "user_tax_question_days",
    "due_date,kind,asked_on",
    userId,
    ({ due_date, kind, asked_on }) =>
      typeof due_date === "string" &&
      isIsoDate(due_date) &&
      isTaxQuestionKind(kind) &&
      typeof asked_on === "string" &&
      isIsoDate(asked_on)
        ? { dueDate: due_date, questionKind: kind, askedOn: asked_on }
        : null
  );
  if (read.ok) read.rows.sort((a, b) => (a.askedOn < b.askedOn ? -1 : 1));
  return read;
}
