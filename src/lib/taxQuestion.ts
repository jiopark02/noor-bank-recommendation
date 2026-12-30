import type { TaxKind } from "./taxAnswer";

/**
 * The kinds of question a user is asked about a tax deadline. Pure.
 *
 * Two of them are spelled like the kinds of an answer (TaxKind), and a third
 * asks whether a stored answer still holds. An enum keeps the two sets apart: a
 * value typed as the kind of an answer is not accepted as the kind of a
 * question, nor the reverse.
 */
export enum TaxQuestionKind {
  TaxDue = "tax_due",
  TaxComplete = "tax_complete",
  Confirm = "confirm",
}

export function isTaxQuestionKind(value: unknown): value is TaxQuestionKind {
  return (
    value === TaxQuestionKind.TaxDue ||
    value === TaxQuestionKind.TaxComplete ||
    value === TaxQuestionKind.Confirm
  );
}

type MustBeTrue<T extends true> = T;

/** Fails to compile when one of the two types is made assignable to the other. */
export type KindsStayApart = MustBeTrue<
  [Extract<TaxKind, TaxQuestionKind>] extends [never]
    ? [TaxQuestionKind] extends [TaxKind]
      ? false
      : true
    : false
>;
