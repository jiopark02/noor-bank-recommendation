import { isTaxDeadline } from "./taxDeadlines";
import { isUserAmountCents } from "./userAmount";

/**
 * A user's answer about one tax deadline: its form, what a request may ask
 * for, and the decision of a write. Pure: no client, no clock, no storage.
 *
 * A deadline has one answer of each kind, and a kind has its own choices, kept
 * apart as the user gave them:
 *   tax_due       amount    the user expects to pay amountCents
 *                 none      nothing to pay
 *                 refund    money comes back
 *                 paid      already paid
 *                 unsure    the user does not know; still an answer
 *   tax_complete  amount    amountCents
 *                 complete  no amount
 */
export const TAX_CHOICES = {
  tax_due: ["amount", "none", "refund", "paid", "unsure"],
  tax_complete: ["amount", "complete"],
} as const;

export type TaxKind = keyof typeof TAX_CHOICES;
export type TaxChoice = (typeof TAX_CHOICES)[TaxKind][number];

export type TaxAnswer = {
  dueDate: string;
  kind: TaxKind;
  choice: TaxChoice;
  /** Whole cents when the choice is "amount", null for every other choice. */
  amountCents: number | null;
};

/**
 * A stored answer, with the moments the database gave it. confirmedAt is null
 * until the user confirms the answer, and again once the answer changes.
 */
export type StoredTaxAnswer = TaxAnswer & { answeredAt: string; confirmedAt: string | null };

export function isTaxKind(value: unknown): value is TaxKind {
  return value === "tax_due" || value === "tax_complete";
}

/** Whether a kind, a choice and an amount go together, as the table's checks have it. */
export function isAnswerOfKind(kind: unknown, choice: unknown, amountCents: unknown): boolean {
  if (!isTaxKind(kind)) return false;
  if ((TAX_CHOICES[kind] as readonly unknown[]).indexOf(choice) === -1) return false;
  return choice === "amount" ? isUserAmountCents(amountCents) : amountCents === null;
}

/** Whether an answer may be stored: a listed deadline, and valid values for its kind. */
export function isTaxAnswer(answer: TaxAnswer): boolean {
  return (
    isTaxDeadline(answer.dueDate) &&
    isAnswerOfKind(answer.kind, answer.choice, answer.amountCents)
  );
}

/** The most bytes a request that saves an answer may carry. */
export const TAX_ANSWER_BODY_MAX_BYTES = 4096;

function ownValue(body: object, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(body, key)
    ? (body as Record<string, unknown>)[key]
    : undefined;
}

/**
 * The answer a request body carries, or null when it carries none that can
 * be stored. Read are `dueDate`, `choice` and `amountCents`, which may be left
 * out or null when the choice is not "amount". Nothing is corrected. The kind
 * is always tax_due, the only one a request can answer. Every other key is
 * ignored, so a body cannot name a kind, a user, the moment of the answer or of
 * its confirmation, or the day of the first use.
 */
export function parseTaxAnswerBody(body: unknown): TaxAnswer | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  const amount = ownValue(body, "amountCents");
  const answer = {
    dueDate: ownValue(body, "dueDate"),
    kind: "tax_due",
    choice: ownValue(body, "choice"),
    amountCents: amount === undefined ? null : amount,
  } as TaxAnswer;
  return isTaxAnswer(answer) ? answer : null;
}

// ---- the route's answers -----------------------------------------------------

/**
 * What a read answers: the tax_due answers, picked field by field. An answer of
 * the other kind and a confirmation are left out; nothing in the browser uses
 * them.
 */
export function dueAnswersOf(rows: readonly StoredTaxAnswer[]): Array<Record<string, unknown>> {
  return rows
    .filter((row) => row.kind === "tax_due")
    .map(({ dueDate, choice, amountCents, answeredAt }) => ({
      dueDate,
      choice,
      amountCents,
      answeredAt,
    }));
}

export const TAX_ANSWER_CODES = {
  REQUEST_TOO_LARGE: "REQUEST_TOO_LARGE",
  TAX_ANSWER_INVALID_REQUEST: "TAX_ANSWER_INVALID_REQUEST",
  TAX_ANSWER_UNAVAILABLE: "TAX_ANSWER_UNAVAILABLE",
  SERVER_ERROR: "SERVER_ERROR",
} as const;

export type TaxAnswerCode = (typeof TAX_ANSWER_CODES)[keyof typeof TAX_ANSWER_CODES];

const TAX_ANSWER_MESSAGES: Record<TaxAnswerCode, string> = {
  REQUEST_TOO_LARGE: "That request is too large.",
  TAX_ANSWER_INVALID_REQUEST: "That isn't an answer we can save.",
  TAX_ANSWER_UNAVAILABLE: "We couldn't load your tax answers right now.",
  SERVER_ERROR: "We couldn't save that just now. Please try again.",
};

export type TaxAnswerResult = { status: number; body: Record<string, unknown> };

export function taxAnswerFailure(status: number, code: TaxAnswerCode): TaxAnswerResult {
  return { status, body: { error: TAX_ANSWER_MESSAGES[code], code } };
}

/**
 * How a request to the route ended, as its log line names it. "unchanged" is a
 * save of the answer already stored, which writes nothing. "failed" is a write
 * that was attempted and is not known to have been made.
 */
export type TaxAnswerOutcome =
  | "read"
  | "saved"
  | "unchanged"
  | "invalid"
  | "too_large"
  | "read_failed"
  | "failed";

/** Never given the answer or a user id, so neither can reach a log line. */
export type TaxAnswerLog = (outcome: TaxAnswerOutcome, code?: string) => void;

export type TaxAnswerSave = (
  userId: string,
  answer: TaxAnswer
) => Promise<{ ok: true; word: "saved" | "unchanged" } | { ok: false; code: string }>;

/**
 * Saves the answer a body carries for the verified user. A body that carries
 * none is 400 and reaches no database; a save that is not known to have been
 * made is 500.
 */
export async function putTaxAnswer(
  userId: string,
  body: unknown,
  save: TaxAnswerSave,
  log: TaxAnswerLog
): Promise<TaxAnswerResult> {
  const answer = parseTaxAnswerBody(body);
  if (answer === null) {
    log("invalid");
    return taxAnswerFailure(400, TAX_ANSWER_CODES.TAX_ANSWER_INVALID_REQUEST);
  }
  const saved = await save(userId, answer);
  if (!saved.ok) {
    log("failed", saved.code);
    return taxAnswerFailure(500, TAX_ANSWER_CODES.SERVER_ERROR);
  }
  log(saved.word);
  return { status: 200, body: { ok: true } };
}
