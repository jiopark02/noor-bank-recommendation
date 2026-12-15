import { readFileSync } from "fs";
import path from "path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect } from "vitest";
import { AddBankButton } from "../../components/plaid/AddBankButton";
import {
  ACCOUNT_LIMIT_NOTICE,
  BANK_CONNECTION_LIMIT,
  CONNECTION_LIMIT_NOTICE,
  LINKED_ACCOUNT_LIMIT,
  isAtConnectionLimit,
  linkedAccountTotal,
  remainingAccountsNotice,
} from "../../components/plaid/connectionLimit";
import {
  ACCOUNT_LIMIT,
  CONNECTION_LIMIT,
  linkAccountLimitRefusal,
  linkLimitRefusal,
} from "../plaidExchange";

/**
 * The "add another bank" button below and at the connection limit.
 *
 * The component is rendered to markup: there is no DOM environment here, so
 * this shows what is drawn in each state, not what a press does. A press is
 * still decided by the server (plaidLinkLimit.test.ts, plaidExchange.test.ts).
 * That the money screen passes the length of its connection list is source
 * only.
 *
 * Mutations that turn this file red:
 *   - the browser's limit or sentence differing from the server's
 *                                              -> "the server's limit and sentence"
 *   - `>=` -> `>` in isAtConnectionLimit        -> "at the limit" / render at the limit
 *   - comparing against the limit minus one     -> "below the limit"
 *   - the button left enabled at the limit      -> "disabled, with the sentence"
 *   - the sentence shown below the limit, or the button disabled there
 *                                              -> "enabled, without the sentence"
 */

/** With no account total given, the button is drawn by the bank count alone. */
function render(connectionCount: number, linkedAccountCount: number | null = null): string {
  return renderToStaticMarkup(
    createElement(AddBankButton, {
      userId: "user-1",
      connectionCount,
      linkedAccountCount,
      onSuccess: () => {},
    })
  );
}

/** The opening tag of the one button in the markup. */
function buttonTag(html: string): string {
  const tags = html.match(/<button\b[^>]*>/g) ?? [];
  expect(tags.length).toBe(1);
  return tags[0];
}

/** The disabled attribute itself, not a `disabled:` class name. */
function isDisabled(tag: string): boolean {
  return / disabled=""/.test(tag);
}

describe("the browser's connection limit", () => {
  it("is the server's limit and sentence", () => {
    expect(BANK_CONNECTION_LIMIT).toBe(CONNECTION_LIMIT);
    expect(CONNECTION_LIMIT_NOTICE).toBe(
      linkLimitRefusal(CONNECTION_LIMIT)?.body.error
    );
    expect(CONNECTION_LIMIT_NOTICE).toContain(String(CONNECTION_LIMIT));
  });

  it("is reached at the limit and above it, not below the limit", () => {
    expect(isAtConnectionLimit(0)).toBe(false);
    expect(isAtConnectionLimit(CONNECTION_LIMIT - 1)).toBe(false);
    expect(isAtConnectionLimit(CONNECTION_LIMIT)).toBe(true);
    expect(isAtConnectionLimit(CONNECTION_LIMIT + 1)).toBe(true);
  });
});

describe("AddBankButton", () => {
  it("below the limit: enabled, without the sentence", () => {
    const html = render(CONNECTION_LIMIT - 1);
    expect(html).toContain("+ Add another bank");
    expect(isDisabled(buttonTag(html))).toBe(false);
    expect(html).not.toContain(CONNECTION_LIMIT_NOTICE);
  });

  it("at the limit: disabled, with the sentence, before any press", () => {
    const html = render(CONNECTION_LIMIT);
    expect(html).toContain("+ Add another bank");
    expect(isDisabled(buttonTag(html))).toBe(true);
    expect(html).toContain(CONNECTION_LIMIT_NOTICE);
  });

  it("above the limit: disabled, with the sentence", () => {
    const html = render(CONNECTION_LIMIT + 1);
    expect(isDisabled(buttonTag(html))).toBe(true);
    expect(html).toContain(CONNECTION_LIMIT_NOTICE);
  });

  it("ties the disabled button to the sentence that explains it", () => {
    const html = render(CONNECTION_LIMIT);
    const described = /aria-describedby="([^"]+)"/.exec(buttonTag(html));
    expect(described).not.toBeNull();
    expect(html).toContain(`<p id="${described?.[1]}"`);
  });
});

// The account limit. The number and the sentences are written out, so a change
// of either turns these red.
const ACCOUNT_SENTENCE = "You can link up to 8 bank accounts. Remove a bank to add another.";

describe("the browser's account limit", () => {
  it("is the server's limit and sentence", () => {
    expect(LINKED_ACCOUNT_LIMIT).toBe(8);
    expect(LINKED_ACCOUNT_LIMIT).toBe(ACCOUNT_LIMIT);
    expect(ACCOUNT_LIMIT_NOTICE).toBe(ACCOUNT_SENTENCE);
    expect(linkAccountLimitRefusal({ ok: true, accounts: 8 })?.body.error).toBe(ACCOUNT_SENTENCE);
  });

  it("sums the listed counts, and one missing count makes the total unknown", () => {
    // MUTATION: a missing count added as 0.
    expect(linkedAccountTotal([])).toBe(0);
    expect(linkedAccountTotal([{ accountCount: 3 }, { accountCount: 0 }, { accountCount: 4 }])).toBe(7);
    expect(linkedAccountTotal([{ accountCount: 3 }, { accountCount: null }])).toBeNull();
    expect(linkedAccountTotal([{ accountCount: 3 }, {}])).toBeNull();
  });

  it("names how many more accounts fit, from 7 down to 1", () => {
    for (let total = 1; total <= 6; total++) {
      expect(remainingAccountsNotice(total)).toBe(`You can link ${8 - total} more accounts.`);
    }
    expect(remainingAccountsNotice(1)).toBe("You can link 7 more accounts.");
    expect(remainingAccountsNotice(7)).toBe("You can link 1 more account.");
    for (const total of [null, 0, 8, 9]) {
      expect(remainingAccountsNotice(total)).toBeNull();
    }
  });
});

describe("AddBankButton with linked accounts", () => {
  it("at the account limit: disabled, with the account sentence", () => {
    for (const total of [8, 9]) {
      const html = render(1, total);
      expect(isDisabled(buttonTag(html))).toBe(true);
      expect(html).toContain(ACCOUNT_SENTENCE);
      expect(html).not.toContain("more account");
    }
  });

  it("below it: enabled, with the line of what still fits", () => {
    const html = render(1, 7);
    expect(isDisabled(buttonTag(html))).toBe(false);
    expect(html).toContain("You can link 1 more account.");
    expect(html).not.toContain(ACCOUNT_SENTENCE);
  });

  it("with an unknown total: enabled, with no line", () => {
    const html = render(1, null);
    expect(isDisabled(buttonTag(html))).toBe(false);
    expect(html).not.toContain("more account");
    expect(html).not.toContain(ACCOUNT_SENTENCE);
  });

  it("at both limits, says the bank limit", () => {
    // MUTATION: the two checks in the other order.
    const html = render(CONNECTION_LIMIT, 8);
    expect(html).toContain(CONNECTION_LIMIT_NOTICE);
    expect(html).not.toContain(ACCOUNT_SENTENCE);
  });

  it("is given the total of the listed connections by the money screen (source)", () => {
    const page = readFileSync(path.resolve(__dirname, "../../app/money/page.tsx"), "utf8");
    expect(page).toContain("linkedAccountCount={linkedAccountTotal(plaidConnections.connections)}");
    const manager = readFileSync(
      path.resolve(__dirname, "../../app/money/ConnectionManager.tsx"),
      "utf8"
    );
    expect(manager).toContain("linkedAccountCount={linkedAccountCount}");
  });
});
