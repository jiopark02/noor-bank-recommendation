import { describe, it, expect } from "vitest";
import {
  SUMMARY_TRANSACTIONS_FIELDS,
  parseSummaryTransactions,
  transactionCategoryLabel,
} from "../bankSummaryView";

/**
 * A transaction's category as the money screen names it, from Plaid's primary
 * personal finance category.
 *
 * Mutations that turn this file red:
 *   - pfcPrimary left out of the transaction list's fields   -> "the list carries …"
 *   - the code drawn as it came                              -> "reads a code as words"
 *   - any string accepted as a code                          -> "draws nothing for …"
 */

function txn(pfcPrimary: unknown) {
  return {
    transactionId: "t1",
    accountId: "a1",
    amountCents: 4000,
    date: "2026-11-27",
    pending: false,
    name: "Grocer",
    merchantName: null,
    category: [],
    pfcPrimary,
  };
}

describe("transactionCategoryLabel", () => {
  it("the list carries pfcPrimary, and a list whose pfcPrimary is not a string or null fails", () => {
    expect(SUMMARY_TRANSACTIONS_FIELDS.listOf).toHaveProperty("pfcPrimary", "string|null");
    expect(parseSummaryTransactions({ transactions: [txn("FOOD_AND_DRINK")] })).not.toBeNull();
    expect(parseSummaryTransactions({ transactions: [txn(null)] })).not.toBeNull();
    expect(parseSummaryTransactions({ transactions: [txn(7)] })).toBeNull();
    const { pfcPrimary: _left, ...without } = txn("FOOD_AND_DRINK");
    expect(parseSummaryTransactions({ transactions: [without] })).toBeNull();
  });

  it("reads a code as words, the first capitalised", () => {
    expect(transactionCategoryLabel({ pfcPrimary: "FOOD_AND_DRINK" })).toBe("Food and drink");
    expect(transactionCategoryLabel({ pfcPrimary: "RENT_AND_UTILITIES" })).toBe("Rent and utilities");
    expect(transactionCategoryLabel({ pfcPrimary: "TRAVEL" })).toBe("Travel");
  });

  it("draws nothing for no category, or for a value that is not a category code", () => {
    for (const value of [null, "", "food_and_drink", "FOOD AND DRINK", "<b>", "_", "X".repeat(65)]) {
      expect(transactionCategoryLabel({ pfcPrimary: value }), String(value)).toBeNull();
    }
  });
});
