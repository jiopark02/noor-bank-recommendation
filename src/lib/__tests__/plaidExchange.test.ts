import { describe, it, expect, vi } from "vitest";
import {
  CONNECTION_LIMIT,
  exchangeForUser,
  isDefiniteDbRejection,
  type ExchangeDeps,
  type ExchangeInput,
  type ExchangeOutcome,
} from "../plaidExchange";
import { storeResultFromInsert } from "../plaidApiUtils";
import { redactPlaidAxiosError } from "../plaidErrorRedaction";

/**
 * POST /api/plaid/exchange-token's decisions, executed.
 *
 * Every assertion runs exchangeForUser with plain injected fakes and observes
 * which dependencies were or were not called — above all itemRemove, whose call
 * is the one step here that cannot be undone. No vi.mock.
 *
 * Each `it` names the mutation to plaidExchange.ts that turns it red.
 *
 * WHAT IT DOES NOT PROVE
 * Nothing about the route above it: whether it verifies the token, or builds
 * these dependencies from the real Plaid client and plaidApiUtils correctly, is
 * not visible from here.
 */

const USER = "user-0b7e";
const NEW_ITEM = "item-new-91c2";
const ACCESS_SENTINEL = "access-sandbox-SENTINEL_access_never_logged_5d1e";
const PUBLIC_SENTINEL = "public-sandbox-SENTINEL_public_never_logged_77a0";

/** An axios-shaped Plaid rejection pushed through the real redaction. */
function plaidRejection(code: string, type = "ITEM_ERROR", status = 400): unknown {
  const error = new Error(`Request failed with status code ${status}`) as Error &
    Record<string, unknown>;
  error.name = "AxiosError";
  error.isAxiosError = true;
  error.config = {
    url: "https://sandbox.plaid.com/item/remove",
    method: "post",
    headers: { "PLAID-SECRET": "FAKE_SECRET_never_real" },
  };
  error.response = {
    status,
    statusText: "Bad Request",
    data: { error_type: type, error_code: code },
  };
  return redactPlaidAxiosError(error);
}

type Spied = ExchangeDeps & {
  readAccountUsage: ReturnType<typeof vi.fn>;
  countItemAccounts: ReturnType<typeof vi.fn>;
  countConnections: ReturnType<typeof vi.fn>;
  findActiveByInstitution: ReturnType<typeof vi.fn>;
  exchange: ReturnType<typeof vi.fn>;
  itemGet: ReturnType<typeof vi.fn>;
  findOwnItem: ReturnType<typeof vi.fn>;
  store: ReturnType<typeof vi.fn>;
  itemRemove: ReturnType<typeof vi.fn>;
  lines: string[];
};

/** The three answers of the duplicate-check read. */
const NO_ACTIVE = { ok: true as const, connection: null };
const ACTIVE_READ_FAILED = { ok: false as const };
function activeFound(row: Record<string, unknown>) {
  return { ok: true as const, connection: row };
}

/** Deps on which everything succeeds and the user has one unrelated bank. */
function passingDeps(): Spied {
  const lines: string[] = [];
  return {
    countConnections: vi.fn(async () => 1),
    accountLimitMode: "enforce" as const,
    readAccountUsage: vi.fn(async () => ({ ok: true as const, accounts: 1 })),
    countItemAccounts: vi.fn(async () => 2),
    findActiveByInstitution: vi.fn(async () => NO_ACTIVE),
    exchange: vi.fn(async () => ({ accessToken: ACCESS_SENTINEL, itemId: NEW_ITEM })),
    itemGet: vi.fn(async () => ({
      institutionId: "ins_server",
      institutionName: "Server Bank",
    })),
    findOwnItem: vi.fn(async () => ({ ok: true as const, connection: null })),
    store: vi.fn(async () => ({ ok: true as const })),
    itemRemove: vi.fn(async () => "req_fake"),
    plaidEnvironment: "sandbox",
    log: (line: string) => {
      lines.push(line);
    },
    lines,
  };
}

const INPUT: ExchangeInput = {
  publicToken: PUBLIC_SENTINEL,
  institutionId: "ins_client",
  institutionName: "Client Bank",
};

function response(outcome: ExchangeOutcome) {
  if (outcome.kind !== "response") {
    throw new Error("expected a response outcome");
  }
  return outcome;
}

describe("connection limit", () => {
  it("refuses at the limit without exchanging", async () => {
    // MUTATION: `count >= CONNECTION_LIMIT` -> `count > CONNECTION_LIMIT`, or the
    // limit check moved below the exchange.
    const deps = passingDeps();
    deps.countConnections.mockResolvedValue(CONNECTION_LIMIT);
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(422);
    expect(out.body.code).toBe("CONNECTION_LIMIT_REACHED");
    expect(typeof out.body.error).toBe("string");
    expect(deps.exchange).not.toHaveBeenCalled();
  });

  it("allows one below the limit", async () => {
    // MUTATION: comparing against CONNECTION_LIMIT - 1.
    const deps = passingDeps();
    deps.countConnections.mockResolvedValue(CONNECTION_LIMIT - 1);
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(200);
    expect(deps.store).toHaveBeenCalledTimes(1);
  });

  it("refuses when the count cannot be read, without exchanging", async () => {
    // MUTATION: treating a null count as 0.
    const deps = passingDeps();
    deps.countConnections.mockResolvedValue(null);
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(503);
    expect(out.body.code).toBe("CONNECTION_CHECK_FAILED");
    expect(deps.exchange).not.toHaveBeenCalled();
  });
});

describe("duplicate check before the exchange", () => {
  it("answers 409 without exchanging", async () => {
    // MUTATION: removing the pre-exchange check.
    const deps = passingDeps();
    deps.findActiveByInstitution.mockResolvedValue(
      activeFound({ institution_name: "Old Bank" })
    );
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(409);
    expect(out.body.code).toBe("ALREADY_CONNECTED");
    expect(out.body.institutionName).toBe("Old Bank");
    expect(deps.exchange).not.toHaveBeenCalled();
  });

  it("proceeds when the read fails", async () => {
    // MUTATION: making the pre-exchange read fail closed.
    const deps = passingDeps();
    deps.findActiveByInstitution.mockRejectedValueOnce(new Error("db down"));
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(deps.exchange).toHaveBeenCalledTimes(1);
    expect(out.status).toBe(200);
  });

  it("proceeds when the read reports a failure as { ok: false }", async () => {
    // MUTATION: treating { ok: false } before the exchange as a refusal.
    const deps = passingDeps();
    deps.findActiveByInstitution.mockResolvedValueOnce(ACTIVE_READ_FAILED);
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(deps.exchange).toHaveBeenCalledTimes(1);
    expect(out.status).toBe(200);
    expect(
      deps.lines.some((l) => l.includes("dedupe_read=failed stage=pre proceeding=true"))
    ).toBe(true);
  });

  it("skips the client check for an empty institution id and checks Plaid's id after", async () => {
    // MUTATION: passing the client id to the post-exchange check, or dropping
    // excludeItemId.
    const deps = passingDeps();
    await exchangeForUser(USER, { ...INPUT, institutionId: "" }, deps);
    expect(deps.findActiveByInstitution).toHaveBeenCalledTimes(1);
    expect(deps.findActiveByInstitution).toHaveBeenCalledWith(
      USER,
      "ins_server",
      NEW_ITEM
    );
  });
});

describe("compensating revocation after the exchange", () => {
  it("revokes when itemGet fails and does not store", async () => {
    // MUTATION: restoring the fallback to the client's institution id.
    const deps = passingDeps();
    deps.itemGet.mockRejectedValue(plaidRejection("INTERNAL_SERVER_ERROR", "API_ERROR", 500));
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(503);
    expect(out.body.code).toBe("INSTITUTION_LOOKUP_FAILED");
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
    expect(deps.itemRemove).toHaveBeenCalledWith(ACCESS_SENTINEL);
    expect(deps.store).not.toHaveBeenCalled();
  });

  it("revokes a duplicate found by Plaid's institution id, then answers 409", async () => {
    // MUTATION: removing the revoke from the post-duplicate branch.
    const deps = passingDeps();
    deps.findActiveByInstitution.mockImplementation(
      async (_u: string, institutionId: string) =>
        institutionId === "ins_server"
          ? activeFound({ institution_name: "Stored Bank" })
          : NO_ACTIVE
    );
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(409);
    expect(out.body.code).toBe("ALREADY_CONNECTED");
    expect(out.body.institutionName).toBe("Stored Bank");
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
    expect(deps.store).not.toHaveBeenCalled();
  });

  it("revokes and refuses when the post-exchange duplicate read fails", async () => {
    // MUTATION: making the post-exchange read fail open.
    const deps = passingDeps();
    deps.findActiveByInstitution.mockImplementation(
      async (_u: string, _i: string, exclude?: string) => {
        if (exclude) throw new Error("db down");
        return NO_ACTIVE;
      }
    );
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(503);
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
    expect(deps.store).not.toHaveBeenCalled();
  });

  it("revokes and answers 503 when the post-exchange read reports { ok: false }", async () => {
    // MUTATION: storing after a post-exchange { ok: false } (failing open).
    const deps = passingDeps();
    deps.findActiveByInstitution.mockImplementation(
      async (_u: string, _i: string, exclude?: string) =>
        exclude ? ACTIVE_READ_FAILED : NO_ACTIVE
    );
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(503);
    expect(out.body.code).toBe("CONNECTION_CHECK_FAILED");
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
    expect(deps.store).not.toHaveBeenCalled();
  });

  it.each(["crypto", "db"] as const)("revokes when the store fails with %s", async (kind) => {
    // MUTATION: removing the revoke from the store-failure branch.
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind, dbErrorCode: kind === "db" ? "08006" : null });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(500);
    expect(out.body.code).toBe("CONNECTION_SAVE_FAILED");
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
  });

  it("keeps the original refusal when the revocation itself fails, and logs it", async () => {
    // MUTATION: dropping the compensate=failed line, or answering differently.
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind: "db", dbErrorCode: null });
    deps.itemRemove.mockRejectedValue(plaidRejection("ITEM_LOCKED"));
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(500);
    expect(out.body.code).toBe("CONNECTION_SAVE_FAILED");
    expect(
      deps.lines.some(
        (l) =>
          l.includes(`item_id=${NEW_ITEM}`) &&
          l.includes("compensate=failed") &&
          l.includes("error_code=ITEM_LOCKED")
      )
    ).toBe(true);
  });

  it("records an Item already gone as item_not_found, not as revoked", async () => {
    // MUTATION: treating every rejection as revoked, or bypassing
    // classifyItemRemoveRejection.
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind: "db", dbErrorCode: null });
    deps.itemRemove.mockRejectedValue(plaidRejection("ITEM_NOT_FOUND"));
    await exchangeForUser(USER, INPUT, deps);
    expect(deps.lines.some((l) => l.includes("compensate=item_not_found"))).toBe(true);
    expect(deps.lines.some((l) => l.includes("compensate=revoked"))).toBe(false);
  });

  it("records a successful revocation with its request id", async () => {
    // MUTATION: dropping the compensate=revoked line.
    const deps = passingDeps();
    deps.itemGet.mockRejectedValue(new Error("boom"));
    await exchangeForUser(USER, INPUT, deps);
    expect(
      deps.lines.some((l) => l.includes("compensate=revoked request_id=req_fake"))
    ).toBe(true);
  });

  it("does not revoke when the exchange itself is refused", async () => {
    // MUTATION: revoking in the exchange catch.
    const deps = passingDeps();
    const refusal = plaidRejection("INVALID_PUBLIC_TOKEN", "INVALID_INPUT");
    deps.exchange.mockRejectedValue(refusal);
    const out = await exchangeForUser(USER, INPUT, deps);
    expect(out).toEqual({ kind: "plaid_error", error: refusal });
    expect(deps.itemRemove).not.toHaveBeenCalled();
  });
});

describe("an Item this user already has is never revoked", () => {
  it("answers success without storing or revoking when the row exists", async () => {
    // MUTATION: removing the early return for an existing row.
    const deps = passingDeps();
    deps.findOwnItem.mockResolvedValue({
      ok: true,
      connection: { institution_name: "Existing Bank", institution_id: "ins_existing" },
    });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(200);
    expect(out.body.institutionName).toBe("Existing Bank");
    expect(out.body.institutionId).toBe("ins_existing");
    expect(deps.store).not.toHaveBeenCalled();
    expect(deps.itemRemove).not.toHaveBeenCalled();
  });

  it("stops without revoking when ownership cannot be read, after one retry", async () => {
    // MUTATION: revoking on this path, or removing the retry.
    const deps = passingDeps();
    deps.findOwnItem.mockResolvedValue({ ok: false });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(503);
    expect(deps.findOwnItem).toHaveBeenCalledTimes(2);
    expect(deps.itemRemove).not.toHaveBeenCalled();
    expect(deps.store).not.toHaveBeenCalled();
    expect(
      deps.lines.some((l) => l.includes("failure=ownership_read revoke=skipped"))
    ).toBe(true);
  });

  it("succeeds on the retry when the first ownership read fails", async () => {
    // MUTATION: removing the retry.
    const deps = passingDeps();
    deps.findOwnItem.mockResolvedValueOnce({ ok: false });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(200);
    expect(deps.store).toHaveBeenCalledTimes(1);
  });

  it("does not revoke on a unique violation once the row is confirmed", async () => {
    // MUTATION: folding unique_violation into the generic store failure, or
    // revoking on 23505 without reading the row.
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind: "unique_violation", dbErrorCode: "23505" });
    deps.findOwnItem
      .mockResolvedValueOnce({ ok: true, connection: null })
      .mockResolvedValueOnce({
        ok: true,
        connection: { institution_name: "Raced Bank", institution_id: "ins_server" },
      });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(200);
    expect(out.body.institutionName).toBe("Raced Bank");
    expect(deps.itemRemove).not.toHaveBeenCalled();
  });

  it.each([
    ["reports a failure", () => ({ ok: false as const })],
    ["throws", () => {
      throw new Error("read failed");
    }],
  ])("does not revoke on a unique violation when the row read %s twice", async (_n, failedRead) => {
    // MUTATION: reading a failed row read as "no row" (revoking), or
    // answering 200 without the confirming read.
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind: "unique_violation", dbErrorCode: "23505" });
    deps.findOwnItem
      .mockResolvedValueOnce({ ok: true, connection: null })
      .mockImplementation(async () => failedRead());
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(500);
    expect(out.body.code).toBe("CONNECTION_SAVE_FAILED");
    expect(deps.itemRemove).not.toHaveBeenCalled();
    // Step 4's read, then the confirming read and its one retry.
    expect(deps.findOwnItem).toHaveBeenCalledTimes(3);
    expect(
      deps.lines.some(
        (l) =>
          l.includes("refused=store_conflict db_error=23505") &&
          l.includes("revoke=skipped reason=recheck_read_failed")
      )
    ).toBe(true);
  });

  it("does not revoke when the confirming read fails once and the retry finds the row", async () => {
    // MUTATION: removing the retry of the confirming read.
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind: "unique_violation", dbErrorCode: "23505" });
    deps.findOwnItem
      .mockResolvedValueOnce({ ok: true, connection: null })
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({
        ok: true,
        connection: { institution_name: "Raced Bank", institution_id: "ins_server" },
      });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(200);
    expect(deps.itemRemove).not.toHaveBeenCalled();
  });
});

describe("a unique violation with no row for the Item is another Item at the same institution", () => {
  it("revokes the new Item and answers the duplicate 409 with Plaid's name", async () => {
    // MUTATION: answering 500 without revoking when the row is absent.
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind: "unique_violation", dbErrorCode: "23505" });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(409);
    expect(out.body.code).toBe("ALREADY_CONNECTED");
    expect(out.body.duplicate).toBe(true);
    expect(out.body.institutionName).toBe("Server Bank");
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
    expect(deps.itemRemove).toHaveBeenCalledWith(ACCESS_SENTINEL);
    expect(
      deps.lines.some(
        (l) =>
          l.includes(`item_id=${NEW_ITEM}`) && l.includes("refused=store_conflict_institution")
      )
    ).toBe(true);
    expect(deps.lines.some((l) => l.includes("compensate=revoked"))).toBe(true);
  });

  it("answers the same body as the duplicate found before the insert", async () => {
    // MUTATION: building this 409 by hand instead of through duplicate().
    const raced = passingDeps();
    raced.store.mockResolvedValue({ ok: false, kind: "unique_violation", dbErrorCode: "23505" });
    const fromInsert = response(await exchangeForUser(USER, INPUT, raced));

    const found = passingDeps();
    found.findActiveByInstitution.mockImplementation(
      async (_u: string, _i: string, exclude?: string) =>
        exclude ? activeFound({ institution_name: "Server Bank" }) : NO_ACTIVE
    );
    const fromRead = response(await exchangeForUser(USER, INPUT, found));
    expect(fromInsert.status).toBe(fromRead.status);
    expect(fromInsert.body).toEqual(fromRead.body);
  });

  it("revokes when the confirming read fails once and the retry finds no row", async () => {
    // MUTATION: treating one failed confirming read as final (no retry).
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind: "unique_violation", dbErrorCode: "23505" });
    deps.findOwnItem
      .mockResolvedValueOnce({ ok: true, connection: null })
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true, connection: null });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(409);
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
  });
});

describe("stored values come from Plaid where Plaid has them", () => {
  it("stores Plaid's institution id and name", async () => {
    // MUTATION: storing the client's id or name ahead of Plaid's.
    const deps = passingDeps();
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(deps.store).toHaveBeenCalledWith(
      USER,
      ACCESS_SENTINEL,
      NEW_ITEM,
      "Server Bank",
      "ins_server",
      2,
      true
    );
    expect(out.body.institutionName).toBe("Server Bank");
    expect(out.body.institutionId).toBe("ins_server");
  });

  it("falls back to the client's name when Plaid reports none", async () => {
    // MUTATION: skipping the client name in the fallback chain.
    const deps = passingDeps();
    deps.itemGet.mockResolvedValue({ institutionId: "ins_server", institutionName: null });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(deps.store.mock.calls[0][3]).toBe("Client Bank");
    expect(out.body.institutionName).toBe("Client Bank");
  });

  it("uses Unknown Institution when neither side has a name", async () => {
    // MUTATION: changing the last fallback.
    const deps = passingDeps();
    deps.itemGet.mockResolvedValue({ institutionId: "ins_server", institutionName: "  " });
    const out = response(
      await exchangeForUser(USER, { ...INPUT, institutionName: "" }, deps)
    );
    expect(deps.store.mock.calls[0][3]).toBe("Unknown Institution");
    expect(out.body.institutionName).toBe("Unknown Institution");
  });

  it("checks Plaid's institution id, excluding the new Item, before it stores", async () => {
    // MUTATION: removing the post-exchange duplicate read.
    const deps = passingDeps();
    await exchangeForUser(USER, INPUT, deps);
    expect(deps.findActiveByInstitution).toHaveBeenCalledWith(USER, "ins_server", NEW_ITEM);
    expect(deps.findActiveByInstitution.mock.invocationCallOrder[1]).toBeLessThan(
      deps.store.mock.invocationCallOrder[0]
    );
  });
});

describe("an Item Plaid reports no institution id for is refused, not stored", () => {
  const missing: Array<[string, string | null]> = [
    ["null", null],
    ["an empty string", ""],
    ["a blank string", "   "],
  ];

  it.each(missing)("does not store when the id is %s, and never falls back to the client's id", async (_n, value) => {
    // MUTATION: removing the missing-id refusal, or
    // `serverInstitutionId ?? clientInstitutionId`.
    const deps = passingDeps();
    deps.itemGet.mockResolvedValue({ institutionId: value, institutionName: "Server Bank" });
    await exchangeForUser(USER, INPUT, deps);
    expect(deps.store).not.toHaveBeenCalled();
    // Only the pre-exchange check ran; there is no server id to check with.
    expect(deps.findActiveByInstitution).toHaveBeenCalledTimes(1);
    expect(deps.findActiveByInstitution).toHaveBeenCalledWith(USER, "ins_client");
  });

  it("revokes the new Item once and answers 502 with a failed lookup's sentence followed by where to turn", async () => {
    // MUTATION: answering without the compensating revocation, answering with
    // the failed lookup's sentence alone, or adding the contact sentence to
    // the failed lookup's answer too.
    const deps = passingDeps();
    deps.itemGet.mockResolvedValue({ institutionId: null, institutionName: "Server Bank" });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(502);
    expect(out.body.code).toBe("INSTITUTION_ID_MISSING");
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
    expect(deps.itemRemove).toHaveBeenCalledWith(ACCESS_SENTINEL);

    const lookupFailed = passingDeps();
    lookupFailed.itemGet.mockRejectedValue(new Error("boom"));
    const failed = response(await exchangeForUser(USER, INPUT, lookupFailed));
    const contact = " If this keeps happening, please contact support.";
    expect(typeof failed.body.error).toBe("string");
    const lookupSentence = String(failed.body.error);
    expect(lookupSentence.length).toBeGreaterThan(0);
    expect(lookupSentence).not.toContain("contact");
    expect(out.body.error).toBe(lookupSentence + contact);
  });

  it("logs the missing id as Plaid's, apart from a failed lookup", async () => {
    // MUTATION: logging this refusal as `refused=item_get`, or dropping
    // `source=plaid`.
    const deps = passingDeps();
    deps.itemGet.mockResolvedValue({ institutionId: null, institutionName: "Server Bank" });
    await exchangeForUser(USER, INPUT, deps);
    expect(
      deps.lines.some(
        (l) =>
          l.includes(`item_id=${NEW_ITEM}`) &&
          l.includes("refused=institution_id_missing") &&
          l.includes("source=plaid")
      )
    ).toBe(true);
    expect(deps.lines.some((l) => l.includes("refused=item_get"))).toBe(false);

    const lookupFailed = passingDeps();
    lookupFailed.itemGet.mockRejectedValue(new Error("boom"));
    await exchangeForUser(USER, INPUT, lookupFailed);
    expect(lookupFailed.lines.some((l) => l.includes("refused=item_get"))).toBe(true);
    expect(lookupFailed.lines.some((l) => l.includes("institution_id_missing"))).toBe(false);
  });

  it("puts no institution id and no token in any line or in the response", async () => {
    // MUTATION: interpolating the client's institution id, Plaid's blank
    // value or a token into the refusal line.
    const deps = passingDeps();
    deps.itemGet.mockResolvedValue({ institutionId: "   ", institutionName: "Server Bank" });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    const text = deps.lines.join("\n") + JSON.stringify(out.body);
    expect(text).not.toContain("ins_client");
    expect(text).not.toContain(ACCESS_SENTINEL);
    expect(text).not.toContain(PUBLIC_SENTINEL);
    expect(deps.lines.some((l) => /source=plaid\s*$/.test(l))).toBe(true);
  });

  it("keeps the 502 when the revocation itself fails, and logs it like any other", async () => {
    // MUTATION: dropping the compensate=failed line on this path, or
    // answering differently when the revocation fails.
    const deps = passingDeps();
    deps.itemGet.mockResolvedValue({ institutionId: null, institutionName: "Server Bank" });
    deps.itemRemove.mockRejectedValue(plaidRejection("ITEM_LOCKED"));
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(502);
    expect(out.body.code).toBe("INSTITUTION_ID_MISSING");
    expect(
      deps.lines.some(
        (l) =>
          l.includes(`item_id=${NEW_ITEM}`) &&
          l.includes("compensate=failed") &&
          l.includes("error_code=ITEM_LOCKED")
      )
    ).toBe(true);
  });
});

describe("tokens never leave through logs or responses", () => {
  const scenarios: Array<[string, (d: Spied) => void]> = [
    ["success", () => {}],
    ["limit", (d) => d.countConnections.mockResolvedValue(CONNECTION_LIMIT)],
    ["itemGet failure", (d) => d.itemGet.mockRejectedValue(new Error(ACCESS_SENTINEL))],
    ["post duplicate", (d) => d.findActiveByInstitution.mockImplementation(
      async (_u: string, _i: string, e?: string) =>
        e ? activeFound({ institution_name: "X" }) : NO_ACTIVE
    )],
    ["store failure + revoke failure", (d) => {
      d.store.mockResolvedValue({ ok: false, kind: "db", dbErrorCode: null });
      d.itemRemove.mockRejectedValue(plaidRejection("ITEM_LOCKED"));
    }],
    ["ownership read failure", (d) => d.findOwnItem.mockResolvedValue({ ok: false })],
    ["missing institution id", (d) =>
      d.itemGet.mockResolvedValue({ institutionId: null, institutionName: "Server Bank" })],
    ["existing row", (d) => d.findOwnItem.mockResolvedValue({
      ok: true, connection: { institution_name: "E", institution_id: null },
    })],
  ];

  it.each(scenarios)("%s", async (_name, arrange) => {
    // MUTATION: interpolating the access token (or the public token) into any
    // log line or response field.
    const deps = passingDeps();
    arrange(deps);
    const out = await exchangeForUser(USER, INPUT, deps);
    const text = deps.lines.join("\n") + JSON.stringify(out.kind === "response" ? out.body : {});
    expect(text).not.toContain(ACCESS_SENTINEL);
    expect(text).not.toContain(PUBLIC_SENTINEL);
  });
});

describe("the row is read again only after a store failure that may have committed", () => {
  const ROW = {
    ok: true as const,
    connection: { institution_name: "Committed Bank", institution_id: "ins_committed" },
  };
  const NO_ROW = { ok: true as const, connection: null };

  it("answers 200 without revoking when a store reported as failed actually committed", async () => {
    // MUTATION: deleting the re-read in the ambiguous store-failure branch
    // (revoking on step 4's answer), or refusing instead of answering 200 when
    // that re-read finds the row.
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind: "db", dbErrorCode: null });
    deps.findOwnItem.mockResolvedValueOnce(NO_ROW).mockResolvedValueOnce(ROW);
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(200);
    expect(out.body.success).toBe(true);
    expect(out.body.institutionName).toBe("Committed Bank");
    expect(out.body.institutionId).toBe("ins_committed");
    expect(deps.findOwnItem).toHaveBeenCalledTimes(2);
    expect(deps.itemRemove).not.toHaveBeenCalled();
    expect(
      deps.lines.some((l) => l.includes("revoke=skipped reason=row_present"))
    ).toBe(true);
  });

  it("revokes a post-exchange duplicate on step 4's answer and keeps the 409", async () => {
    // Replaces the C8 test that expected a re-read here: the public token is
    // spent, so no other request can have stored this Item before the insert.
    // MUTATION: re-reading the row in `refuse` (the C8 behavior), so a
    // second findOwnItem call is made and a row there would skip the revoke.
    const deps = passingDeps();
    deps.findActiveByInstitution.mockImplementation(
      async (_u: string, institutionId: string) =>
        institutionId === "ins_server"
          ? activeFound({ institution_name: "Stored Bank" })
          : NO_ACTIVE
    );
    deps.findOwnItem.mockResolvedValueOnce(NO_ROW).mockResolvedValueOnce(ROW);
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(409);
    expect(out.body.code).toBe("ALREADY_CONNECTED");
    expect(deps.findOwnItem).toHaveBeenCalledTimes(1);
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
  });

  it("keeps the original refusal without revoking when the re-read fails", async () => {
    // MUTATION: treating a failed re-read as "no row" (revoking anyway), or
    // dropping the recheck_read_failed line.
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind: "db", dbErrorCode: null });
    deps.findOwnItem
      .mockResolvedValueOnce(NO_ROW)
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: false });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(500);
    expect(out.body.code).toBe("CONNECTION_SAVE_FAILED");
    expect(deps.itemRemove).not.toHaveBeenCalled();
    expect(
      deps.lines.some(
        (l) =>
          l.includes(`item_id=${NEW_ITEM}`) &&
          l.includes("revoke=skipped reason=recheck_read_failed")
      )
    ).toBe(true);
  });

  it("treats a thrown re-read after an ambiguous store failure as a failed one", async () => {
    // Replaces the C8 test that re-read after an itemGet failure, which no
    // longer re-reads.
    // MUTATION: calling deps.findOwnItem directly in the store-failure re-read
    // instead of readOwnItem, so the throw escapes.
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind: "db", dbErrorCode: null });
    deps.findOwnItem
      .mockResolvedValueOnce(NO_ROW)
      .mockRejectedValueOnce(new Error("db down"))
      .mockRejectedValueOnce(new Error("db down"));
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(500);
    expect(out.body.code).toBe("CONNECTION_SAVE_FAILED");
    expect(deps.itemRemove).not.toHaveBeenCalled();
  });
});

describe("only a store failure that may have committed is re-read", () => {
  const NO_ROW = { ok: true as const, connection: null };

  const preStore: Array<[string, (d: Spied) => void]> = [
    ["post-exchange duplicate", (d) => d.findActiveByInstitution.mockImplementation(
      async (_u: string, _i: string, e?: string) =>
        e ? activeFound({ institution_name: "X" }) : NO_ACTIVE
    )],
    ["itemGet failure", (d) => d.itemGet.mockRejectedValue(new Error("boom"))],
    ["post-exchange duplicate read failure", (d) => d.findActiveByInstitution.mockImplementation(
      async (_u: string, _i: string, e?: string) => {
        if (e) throw new Error("db down");
        return NO_ACTIVE;
      }
    )],
  ];

  it.each(preStore)("(a) %s: revokes without reading the row again", async (_n, arrange) => {
    // MUTATION: adding a findOwnItem re-read before compensateRevoke in
    // `refuse`.
    const deps = passingDeps();
    arrange(deps);
    await exchangeForUser(USER, INPUT, deps);
    expect(deps.findOwnItem).toHaveBeenCalledTimes(1);
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
  });

  const definite: Array<[string, "crypto" | "db", string | null]> = [
    ["crypto", "crypto", null],
    ["db 23514 (check violation)", "db", "23514"],
    ["db 42501 (insufficient privilege)", "db", "42501"],
    // The insert names a user with no profile row, where plaid_connections
    // references public.users. Nothing was stored, so the new Item is revoked.
    ["db 23503 (foreign key violation)", "db", "23503"],
  ];

  it.each(definite)("(b) %s: revokes without reading the row again", async (_n, kind, code) => {
    // MUTATION: sending crypto, or a definite SQLSTATE, through the ambiguous
    // re-read (dropping either early `refuse`).
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind, dbErrorCode: code });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(500);
    expect(deps.findOwnItem).toHaveBeenCalledTimes(1);
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
    expect(deps.lines.some((l) => l.includes("store_failed"))).toBe(false);
  });

  it("(c) a code-less db failure whose first re-read fails revokes once the retry finds no row", async () => {
    // MUTATION: removing the re-read's retry (the first failure then skips
    // the revoke).
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind: "db", dbErrorCode: null });
    deps.findOwnItem
      .mockResolvedValueOnce(NO_ROW)
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce(NO_ROW);
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(500);
    expect(out.body.code).toBe("CONNECTION_SAVE_FAILED");
    expect(deps.findOwnItem).toHaveBeenCalledTimes(3);
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
    expect(deps.lines.some((l) => l.includes("store_failed db_error=none"))).toBe(true);
    expect(deps.lines.some((l) => l.includes("refused=store_db db_error=none"))).toBe(true);
  });

  it("(d) both re-reads failing: no revoke, 500, recheck_read_failed on the refused line", async () => {
    // MUTATION: revoking when both re-reads fail, or logging the skip on a
    // line without `refused=store_db`.
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind: "db", dbErrorCode: null });
    deps.findOwnItem
      .mockResolvedValueOnce(NO_ROW)
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: false });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(500);
    expect(out.body.code).toBe("CONNECTION_SAVE_FAILED");
    expect(deps.itemRemove).not.toHaveBeenCalled();
    expect(
      deps.lines.some(
        (l) =>
          l.includes("refused=store_db db_error=none") &&
          l.includes("revoke=skipped reason=recheck_read_failed")
      )
    ).toBe(true);
  });

  it.each(["PGRST301", "08006", null])(
    "(e) ambiguous failure (%s) with the row present: 200 and no refused= line",
    async (code) => {
      // MUTATION: logging `refused=` before the re-read, or treating this code
      // as a definite rejection (revoking without reading).
      const deps = passingDeps();
      deps.store.mockResolvedValue({ ok: false, kind: "db", dbErrorCode: code });
      deps.findOwnItem.mockResolvedValueOnce(NO_ROW).mockResolvedValueOnce({
        ok: true,
        connection: { institution_name: "Committed Bank", institution_id: "ins_committed" },
      });
      const out = response(await exchangeForUser(USER, INPUT, deps));
      expect(out.status).toBe(200);
      expect(out.body.institutionName).toBe("Committed Bank");
      expect(deps.itemRemove).not.toHaveBeenCalled();
      expect(deps.lines.some((l) => l.includes("refused="))).toBe(false);
      expect(deps.lines.some((l) => l.includes("store_failed"))).toBe(true);
      expect(
        deps.lines.some((l) => l.includes("resolved=already_stored stage=recheck"))
      ).toBe(true);
    }
  );
});

describe("(f) isDefiniteDbRejection", () => {
  it("is true for SQLSTATEs the server sends when it rejects a statement", () => {
    // MUTATION: returning false for every code, or dropping the F0/HV/P0
    // classes.
    for (const code of ["23514", "23503", "42501", "23505", "22001", "40001", "57014", "P0001", "F0000", "HV000"]) {
      expect(isDefiniteDbRejection(code)).toBe(true);
    }
  });

  it("is false for node errno codes that are also five letters", () => {
    // MUTATION: accepting any five-character [0-9A-Z] code as a SQLSTATE
    // (dropping the leading-digit / class requirement).
    for (const code of ["EPIPE", "EPERM", "EBADF"]) {
      expect(isDefiniteDbRejection(code)).toBe(false);
    }
  });

  it("is false for classes that can arrive after a commit", () => {
    // MUTATION: removing the 08 / 57P / 58 exclusions, or adding XX to the
    // definite classes.
    for (const code of ["08006", "08000", "57P01", "57P02", "58030", "XX000"]) {
      expect(isDefiniteDbRejection(code)).toBe(false);
    }
  });

  it("(C10 a) is false for 40003 and true for the rest of class 40", () => {
    // MUTATION: removing the `code === "40003"` exclusion (40003 then counts
    // as definite), or excluding the whole 40 class (40001 / 40P01 then go
    // ambiguous).
    expect(isDefiniteDbRejection("40003")).toBe(false);
    expect(isDefiniteDbRejection("40001")).toBe(true);
    expect(isDefiniteDbRejection("40P01")).toBe(true);
  });

  it("is false for PostgREST codes, null and malformed codes", () => {
    // MUTATION: matching a prefix instead of the whole code (dropping `^`/`$`),
    // or treating null as definite.
    for (const code of [null, "", "PGRST301", "PGRST000", "2351", "235144", "23a14", " 23514"]) {
      expect(isDefiniteDbRejection(code)).toBe(false);
    }
  });
});

describe("institution names are cut by code point, including the client's", () => {
  it("(g) keeps a character outside the BMP whole at the boundary", async () => {
    // MUTATION: cutting with String#slice (UTF-16 units) instead of
    // Array.from, which leaves half a surrogate pair.
    const deps = passingDeps();
    const name = "A".repeat(79) + "\u{1F600}" + "tail";
    deps.itemGet.mockResolvedValue({ institutionId: "ins_server", institutionName: name });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    const stored = deps.store.mock.calls[0][3] as string;
    expect(stored).toBe("A".repeat(79) + "\u{1F600}");
    expect(Array.from(stored)).toHaveLength(80);
    expect(out.body.institutionName).toBe(stored);
  });

  it("(h) caps a long client name in the pre-exchange 409", async () => {
    // MUTATION: removing capName both where the client name is read and
    // inside duplicate() (either one alone still caps it), or
    // INSTITUTION_NAME_MAX = 79.
    const deps = passingDeps();
    deps.findActiveByInstitution.mockResolvedValue(activeFound({ institution_name: null }));
    const long = "Z".repeat(120);
    const out = response(
      await exchangeForUser(USER, { ...INPUT, institutionName: long }, deps)
    );
    expect(out.status).toBe(409);
    expect(out.body.institutionName).toBe("Z".repeat(80));
    expect(deps.exchange).not.toHaveBeenCalled();
  });

  it("(h) caps a long client name in the step 4 answer", async () => {
    // MUTATION: removing capName both where the client name is read and
    // inside connected() (either one alone still caps it), or
    // INSTITUTION_NAME_MAX = 79.
    const deps = passingDeps();
    deps.findOwnItem.mockResolvedValue({
      ok: true,
      connection: { institution_name: null, institution_id: null },
    });
    const out = response(
      await exchangeForUser(USER, { ...INPUT, institutionName: "Y".repeat(120) }, deps)
    );
    expect(out.status).toBe(200);
    expect(out.body.institutionName).toBe("Y".repeat(80));
  });
});

describe("names in responses are capped even when they were never stored by this request", () => {
  it("(C10 b) caps Plaid's name in the post-exchange 409 when the stored row has none", async () => {
    // MUTATION: removing capName inside duplicate().
    const deps = passingDeps();
    const plaidName = "P".repeat(79) + "\u{1F3E6}" + "Q".repeat(20);
    deps.itemGet.mockResolvedValue({ institutionId: "ins_server", institutionName: plaidName });
    deps.findActiveByInstitution.mockImplementation(
      async (_u: string, _i: string, exclude?: string) =>
        exclude ? activeFound({ institution_name: "" }) : NO_ACTIVE
    );
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(409);
    const name = out.body.institutionName as string;
    expect(Array.from(name)).toHaveLength(80);
    expect(name).toBe("P".repeat(79) + "\u{1F3E6}");
  });

  it("(C10 c) caps a long name from the row step 4 found", async () => {
    // MUTATION: removing capName inside connected().
    const deps = passingDeps();
    deps.findOwnItem.mockResolvedValue({
      ok: true,
      connection: { institution_name: "R".repeat(120), institution_id: "ins_existing" },
    });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(200);
    const name = out.body.institutionName as string;
    expect(Array.from(name)).toHaveLength(80);
    expect(name).toBe("R".repeat(80));
    expect(deps.store).not.toHaveBeenCalled();
  });
});

describe("a minted Item is logged as soon as it exists", () => {
  const itemLines = (d: Spied) =>
    d.lines.filter((l) => l.includes(`item_id=${NEW_ITEM}`));

  const scenarios: Array<[string, (d: Spied) => void]> = [
    ["success", () => {}],
    ["itemGet failure", (d) => d.itemGet.mockRejectedValue(new Error("boom"))],
    ["missing institution id", (d) =>
      d.itemGet.mockResolvedValue({ institutionId: null, institutionName: "Server Bank" })],
    ["store failure", (d) =>
      d.store.mockResolvedValue({ ok: false, kind: "db", dbErrorCode: null })],
    ["ownership read failure", (d) => d.findOwnItem.mockResolvedValue({ ok: false })],
    ["unique violation, row present", (d) => {
      d.store.mockResolvedValue({ ok: false, kind: "unique_violation", dbErrorCode: "23505" });
      d.findOwnItem
        .mockResolvedValueOnce({ ok: true, connection: null })
        .mockResolvedValue({
          ok: true,
          connection: { institution_name: "Raced Bank", institution_id: "ins_server" },
        });
    }],
    ["unique violation, row absent", (d) =>
      d.store.mockResolvedValue({ ok: false, kind: "unique_violation", dbErrorCode: "23505" })],
    ["unique violation, row unreadable", (d) => {
      d.store.mockResolvedValue({ ok: false, kind: "unique_violation", dbErrorCode: "23505" });
      d.findOwnItem
        .mockResolvedValueOnce({ ok: true, connection: null })
        .mockResolvedValue({ ok: false });
    }],
  ];

  it.each(scenarios)("%s: minted comes first and is paired with an outcome", async (_n, arrange) => {
    // MUTATION: removing the `minted` emit, or moving it below step 4.
    const deps = passingDeps();
    arrange(deps);
    await exchangeForUser(USER, INPUT, deps);
    const lines = itemLines(deps);
    expect(lines[0]).toBe(`[plaid-exchange] user_id=${USER} item_id=${NEW_ITEM} minted`);
    expect(
      lines
        .slice(1)
        .some((l) => /resolved=|compensate=|revoke=skipped|refused=/.test(l))
    ).toBe(true);
  });

  it("logs no minted line when the exchange is refused", async () => {
    // MUTATION: emitting `minted` before the exchange resolves.
    const deps = passingDeps();
    deps.exchange.mockRejectedValue(plaidRejection("INVALID_PUBLIC_TOKEN", "INVALID_INPUT"));
    await exchangeForUser(USER, INPUT, deps);
    expect(deps.lines.some((l) => l.includes("minted"))).toBe(false);
  });
});

describe("institution names are stored at most 80 characters long", () => {
  const LONG = "B".repeat(81) + "ank of Somewhere Very Long";

  it("caps Plaid's name and answers with the stored value", async () => {
    // MUTATION: removing capName from the final institutionName (the stored
    // value is then uncapped), or INSTITUTION_NAME_MAX = 79.
    const deps = passingDeps();
    deps.itemGet.mockResolvedValue({ institutionId: "ins_server", institutionName: LONG });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    const stored = deps.store.mock.calls[0][3] as string;
    expect(stored).toHaveLength(80);
    expect(stored).toBe(LONG.slice(0, 80));
    expect(out.body.institutionName).toBe(stored);
  });

  it("caps the client's name when it is the fallback", async () => {
    // MUTATION: removing capName both where the client name is read and from
    // the final institutionName (either one alone still caps it), or
    // INSTITUTION_NAME_MAX = 79.
    const deps = passingDeps();
    deps.itemGet.mockResolvedValue({ institutionId: "ins_server", institutionName: null });
    const out = response(
      await exchangeForUser(USER, { ...INPUT, institutionName: LONG }, deps)
    );
    const stored = deps.store.mock.calls[0][3] as string;
    expect(stored).toHaveLength(80);
    expect(out.body.institutionName).toBe(stored);
  });

  it("leaves an 80-character name whole", async () => {
    // MUTATION: an off-by-one cap (INSTITUTION_NAME_MAX = 79, or
    // `.slice(0, INSTITUTION_NAME_MAX - 1)` inside capName).
    const deps = passingDeps();
    const exact = "C".repeat(80);
    deps.itemGet.mockResolvedValue({ institutionId: "ins_server", institutionName: exact });
    await exchangeForUser(USER, INPUT, deps);
    expect(deps.store.mock.calls[0][3]).toBe(exact);
  });
});

describe("storeResultFromInsert", () => {
  it("reports success when there is no error", () => {
    expect(storeResultFromInsert(null)).toEqual({ ok: true });
  });

  it("reports 23505 as unique_violation", () => {
    // MUTATION: removing the 23505 comparison.
    expect(storeResultFromInsert({ code: "23505", message: "dup" })).toEqual({
      ok: false,
      kind: "unique_violation",
      dbErrorCode: "23505",
    });
  });

  it("reports any other code, or none, as db", () => {
    expect(storeResultFromInsert({ code: "23514" })).toEqual({
      ok: false,
      kind: "db",
      dbErrorCode: "23514",
    });
    expect(storeResultFromInsert({ message: "no code" })).toEqual({
      ok: false,
      kind: "db",
      dbErrorCode: null,
    });
  });

  it("reports a foreign key violation as db, not unique_violation", () => {
    // MUTATION: treating every class-23 code as unique_violation, which would
    // skip the revocation of an Item that was never stored.
    expect(storeResultFromInsert({ code: "23503" })).toEqual({
      ok: false,
      kind: "db",
      dbErrorCode: "23503",
    });
  });
});

describe("the store refuses at the limit under its lock", () => {
  // Step 1 counted below the limit, then another exchange of the same user
  // stored first; the store's own count under the lock is at the limit.
  it("answers 422 CONNECTION_LIMIT_REACHED and revokes the new Item exactly once", async () => {
    // MUTATION: treating kind `limit` as success, folding it into the
    // ambiguous re-read, or returning without the compensating revocation.
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind: "limit", dbErrorCode: null });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(422);
    expect(out.body.code).toBe("CONNECTION_LIMIT_REACHED");
    expect(out.body.error).toBe(
      `You can connect up to ${CONNECTION_LIMIT} banks. Remove one to add another.`
    );
    expect(deps.store).toHaveBeenCalledTimes(1);
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
    expect(deps.itemRemove).toHaveBeenCalledWith(ACCESS_SENTINEL);
    expect(deps.itemRemove.mock.invocationCallOrder[0]).toBeGreaterThan(
      deps.store.mock.invocationCallOrder[0]
    );
    // Step 4's read, then one read of this Item's row before revoking.
    expect(deps.findOwnItem).toHaveBeenCalledTimes(2);
    expect(
      deps.lines.some(
        (l) => l.includes(`item_id=${NEW_ITEM}`) && l.includes("refused=store_limit")
      )
    ).toBe(true);
    expect(deps.lines.some((l) => l.includes("compensate=revoked"))).toBe(true);
    expect(deps.lines.some((l) => l.includes("resolved="))).toBe(false);
    expect(deps.lines.some((l) => l.includes("store_failed"))).toBe(false);
    expect(deps.lines.join("\n")).not.toContain(ACCESS_SENTINEL);
  });

  it("answers the same 422 even when the revocation fails", async () => {
    // MUTATION: letting a failed compensating revocation change the answer.
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind: "limit", dbErrorCode: null });
    deps.itemRemove.mockRejectedValue(plaidRejection("INTERNAL_SERVER_ERROR", "API_ERROR", 500));
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(422);
    expect(out.body.code).toBe("CONNECTION_LIMIT_REACHED");
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
    expect(deps.lines.some((l) => l.includes("compensate=failed"))).toBe(true);
  });

  it("treats a lock wait that ran out (55P03) as a definite rejection: revoke and 500", async () => {
    // MUTATION: adding class 55 to the ambiguous codes, which would re-read
    // instead of revoking.
    const deps = passingDeps();
    deps.store.mockResolvedValue({ ok: false, kind: "db", dbErrorCode: "55P03" });
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(500);
    expect(out.body.code).toBe("CONNECTION_SAVE_FAILED");
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
    expect(deps.findOwnItem).toHaveBeenCalledTimes(1);
  });
});

describe("a limit answer is decided by this Item's row, as a unique violation is", () => {
  // The store function counts before it inserts, so a row for this Item that
  // is already counted turns what would be a 23505 into a limit answer.
  const NO_ROW = { ok: true as const, connection: null };
  const LIMIT = { ok: false as const, kind: "limit" as const, dbErrorCode: null };
  const ROW = {
    ok: true as const,
    connection: { institution_name: "Counted Bank", institution_id: "ins_counted" },
  };

  it("answers 200 with the row's values and never revokes when the row exists", async () => {
    // MUTATION: revoking on a limit answer without reading the row, or
    // revoking even when the read finds the row.
    const deps = passingDeps();
    deps.store.mockResolvedValue(LIMIT);
    deps.findOwnItem.mockResolvedValueOnce(NO_ROW).mockResolvedValueOnce(ROW);
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(200);
    expect(out.body.success).toBe(true);
    expect(out.body.institutionName).toBe("Counted Bank");
    expect(out.body.institutionId).toBe("ins_counted");
    expect(deps.itemRemove).not.toHaveBeenCalled();
    expect(deps.findOwnItem).toHaveBeenCalledTimes(2);
    expect(deps.lines.some((l) => l.includes("refused="))).toBe(false);
    expect(
      deps.lines.some(
        (l) => l.includes(`item_id=${NEW_ITEM}`) && l.includes("resolved=already_stored stage=limit")
      )
    ).toBe(true);
  });

  it("answers 422 and revokes exactly once when the read finds no row", async () => {
    // MUTATION: answering anything but the limit refusal when the row is
    // absent, or skipping the compensating revocation.
    const deps = passingDeps();
    deps.store.mockResolvedValue(LIMIT);
    deps.findOwnItem.mockResolvedValueOnce(NO_ROW).mockResolvedValueOnce(NO_ROW);
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(422);
    expect(out.body.code).toBe("CONNECTION_LIMIT_REACHED");
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
    expect(deps.itemRemove).toHaveBeenCalledWith(ACCESS_SENTINEL);
    expect(deps.itemRemove.mock.invocationCallOrder[0]).toBeGreaterThan(
      deps.findOwnItem.mock.invocationCallOrder[1]
    );
  });

  it("retries a failed read once and finds the row: 200, no revoke", async () => {
    // MUTATION: removing the retry of the read on the limit answer.
    const deps = passingDeps();
    deps.store.mockResolvedValue(LIMIT);
    deps.findOwnItem
      .mockResolvedValueOnce(NO_ROW)
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce(ROW);
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(200);
    expect(deps.itemRemove).not.toHaveBeenCalled();
    expect(deps.findOwnItem).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["reports a failure", () => ({ ok: false as const })],
    ["throws", () => {
      throw new Error("read failed");
    }],
  ])("when the read %s twice, answers as a unique violation's failed read does", async (_n, failedRead) => {
    // MUTATION: reading a failed read as "no row" (revoking and answering
    // 422), or answering differently from the unique-violation path.
    const limited = passingDeps();
    limited.store.mockResolvedValue(LIMIT);
    limited.findOwnItem
      .mockResolvedValueOnce(NO_ROW)
      .mockImplementation(async () => failedRead());
    const fromLimit = response(await exchangeForUser(USER, INPUT, limited));

    const conflicted = passingDeps();
    conflicted.store.mockResolvedValue({ ok: false, kind: "unique_violation", dbErrorCode: "23505" });
    conflicted.findOwnItem
      .mockResolvedValueOnce(NO_ROW)
      .mockImplementation(async () => failedRead());
    const fromConflict = response(await exchangeForUser(USER, INPUT, conflicted));

    expect(fromLimit.status).toBe(500);
    expect(fromLimit.body.code).toBe("CONNECTION_SAVE_FAILED");
    expect(fromLimit.status).toBe(fromConflict.status);
    expect(fromLimit.body).toEqual(fromConflict.body);
    expect(limited.itemRemove).not.toHaveBeenCalled();
    expect(limited.itemRemove.mock.calls.length).toBe(conflicted.itemRemove.mock.calls.length);
    expect(limited.findOwnItem).toHaveBeenCalledTimes(3);
    expect(
      limited.lines.some(
        (l) =>
          l.includes(`item_id=${NEW_ITEM}`) &&
          l.includes("refused=store_limit revoke=skipped reason=recheck_read_failed")
      )
    ).toBe(true);
    expect(limited.lines.some((l) => l.includes("compensate="))).toBe(false);
  });
});

// The account limit. The number and the sentences are written out, so a change
// of either turns these red.
const AT_LIMIT_SENTENCE = "You can link up to 8 bank accounts. Remove a bank to add another.";
const OVERFLOW_SENTENCE =
  "This bank would put you over the limit of 8 linked accounts. If your bank lets you choose which accounts to share, try again with fewer. Otherwise, remove a bank first.";
const UNKNOWN_SENTENCE =
  "We couldn't confirm how many bank accounts you have linked. If a bank needs attention, re-link or remove it, then try again.";

function usage(accounts: number | null) {
  return async () => ({ ok: true as const, accounts });
}

describe("account limit, before the exchange", () => {
  it("refuses at the limit and above it, without exchanging", async () => {
    // MUTATION: `usage.accounts >= ACCOUNT_LIMIT` -> `>`.
    for (const accounts of [8, 9]) {
      const deps = passingDeps();
      deps.readAccountUsage.mockImplementation(usage(accounts));
      const out = response(await exchangeForUser(USER, INPUT, deps));
      expect(out.status).toBe(422);
      expect(out.body).toEqual({ error: AT_LIMIT_SENTENCE, code: "ACCOUNT_LIMIT_REACHED" });
      expect(deps.exchange).not.toHaveBeenCalled();
      expect(deps.itemRemove).not.toHaveBeenCalled();
    }
  });

  it("proceeds one below the limit", async () => {
    // MUTATION: comparing against ACCOUNT_LIMIT - 1.
    const deps = passingDeps();
    deps.readAccountUsage.mockImplementation(usage(7));
    expect(response(await exchangeForUser(USER, INPUT, deps)).status).toBe(200);
    expect(deps.exchange).toHaveBeenCalledTimes(1);
  });

  it("refuses when the usage cannot be read, without exchanging", async () => {
    // MUTATION: reading a failed read as 0 accounts.
    for (const read of [
      async () => ({ ok: false as const }),
      async () => {
        throw new Error("db down");
      },
    ]) {
      const deps = passingDeps();
      deps.readAccountUsage.mockImplementation(read);
      const out = response(await exchangeForUser(USER, INPUT, deps));
      expect(out.status).toBe(503);
      expect(out.body.code).toBe("CONNECTION_CHECK_FAILED");
      expect(deps.exchange).not.toHaveBeenCalled();
    }
  });

  it("refuses an unknown count, without exchanging", async () => {
    // MUTATION: `usage.accounts ?? 0`.
    const deps = passingDeps();
    deps.readAccountUsage.mockImplementation(usage(null));
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(503);
    expect(out.body).toEqual({ error: UNKNOWN_SENTENCE, code: "ACCOUNT_COUNT_UNKNOWN" });
    expect(deps.exchange).not.toHaveBeenCalled();
  });
});

describe("account limit, the new bank's count", () => {
  it("revokes when the count cannot be read, and stores nothing", async () => {
    // MUTATION: a count of 0 in the catch, or the integer check removed.
    for (const count of [
      async () => {
        throw new Error("accounts down");
      },
      async () => -1,
      async () => 1.5,
      async () => Number.NaN,
    ]) {
      const deps = passingDeps();
      deps.countItemAccounts.mockImplementation(count);
      const out = response(await exchangeForUser(USER, INPUT, deps));
      expect(out.status).toBe(503);
      expect(out.body.code).toBe("CONNECTION_CHECK_FAILED");
      expect(deps.itemRemove).toHaveBeenCalledTimes(1);
      expect(deps.store).not.toHaveBeenCalled();
    }
  });

  it("stores the count the issued token answered with", async () => {
    // MUTATION: passing a constant, or counting before the exchange.
    const deps = passingDeps();
    deps.countItemAccounts.mockResolvedValue(4);
    await exchangeForUser(USER, INPUT, deps);
    expect(deps.countItemAccounts).toHaveBeenCalledWith(ACCESS_SENTINEL);
    expect(deps.store.mock.calls[0].slice(5)).toEqual([4, true]);
  });

  it("is not asked for a duplicate", async () => {
    // MUTATION: moving the count above the duplicate check.
    const deps = passingDeps();
    deps.findActiveByInstitution
      .mockResolvedValueOnce(NO_ACTIVE)
      .mockResolvedValueOnce(activeFound({ institution_name: "Old Bank" }));
    expect(response(await exchangeForUser(USER, INPUT, deps)).status).toBe(409);
    expect(deps.countItemAccounts).not.toHaveBeenCalled();
  });
});

describe("account limit, the store's answers", () => {
  const overflow = { ok: false, kind: "account_limit", dbErrorCode: null };
  const unknown = { ok: false, kind: "account_unknown", dbErrorCode: null };

  it("an overflow with no row for the Item revokes it and says so", async () => {
    // MUTATION: returning the failure without `refuse`.
    const deps = passingDeps();
    deps.store.mockResolvedValue(overflow);
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(422);
    expect(out.body).toEqual({ error: OVERFLOW_SENTENCE, code: "ACCOUNT_LIMIT_REACHED" });
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
    expect(deps.lines.some((l) => l.includes("refused=store_account_limit accounts_new=2"))).toBe(true);
  });

  it("an unknown answer with no row for the Item revokes it and answers 503", async () => {
    // MUTATION: letting this kind fall through to the generic `db` branch.
    const deps = passingDeps();
    deps.store.mockResolvedValue(unknown);
    const out = response(await exchangeForUser(USER, INPUT, deps));
    expect(out.status).toBe(503);
    expect(out.body).toEqual({ error: UNKNOWN_SENTENCE, code: "ACCOUNT_COUNT_UNKNOWN" });
    expect(deps.itemRemove).toHaveBeenCalledTimes(1);
  });

  it("with a row for the Item, either answer is success and nothing is revoked", async () => {
    // MUTATION: skipping the own-row read.
    for (const answer of [overflow, unknown]) {
      const deps = passingDeps();
      deps.store.mockResolvedValue(answer);
      deps.findOwnItem
        .mockResolvedValueOnce({ ok: true, connection: null })
        .mockResolvedValue({ ok: true, connection: { institution_name: "Server Bank" } });
      expect(response(await exchangeForUser(USER, INPUT, deps)).status).toBe(200);
      expect(deps.itemRemove).not.toHaveBeenCalled();
    }
  });

  it("with the row unreadable twice, nothing is revoked and the answer is 500", async () => {
    // MUTATION: reading a failed read as no row.
    const deps = passingDeps();
    deps.store.mockResolvedValue(overflow);
    deps.findOwnItem
      .mockResolvedValueOnce({ ok: true, connection: null })
      .mockResolvedValue({ ok: false });
    expect(response(await exchangeForUser(USER, INPUT, deps)).status).toBe(500);
    expect(deps.itemRemove).not.toHaveBeenCalled();
    expect(
      deps.lines.some((l) =>
        l.includes("refused=store_account_limit revoke=skipped reason=recheck_read_failed")
      )
    ).toBe(true);
  });
});

describe("account limit switched off", () => {
  it("neither reads the usage nor refuses on it, and tells the store not to enforce", async () => {
    // MUTATION: reading the usage, or passing true to the store, while off.
    const deps = passingDeps();
    deps.accountLimitMode = "off";
    deps.readAccountUsage.mockImplementation(usage(null));
    expect(response(await exchangeForUser(USER, INPUT, deps)).status).toBe(200);
    expect(deps.readAccountUsage).not.toHaveBeenCalled();
    expect(deps.store.mock.calls[0].slice(5)).toEqual([2, false]);
  });

  it("stores a bank whose count cannot be read, with no count, and does not revoke it", async () => {
    // MUTATION: refusing on the unread count while off.
    const deps = passingDeps();
    deps.accountLimitMode = "off";
    deps.countItemAccounts.mockRejectedValue(new Error("accounts down"));
    expect(response(await exchangeForUser(USER, INPUT, deps)).status).toBe(200);
    expect(deps.store.mock.calls[0].slice(5)).toEqual([null, false]);
    expect(deps.itemRemove).not.toHaveBeenCalled();
    expect(deps.lines.some((l) => l.includes("account_count=unread"))).toBe(true);
  });

  it("leaves the connection limit as it was", async () => {
    // MUTATION: the switch also skipping the connection limit.
    const deps = passingDeps();
    deps.accountLimitMode = "off";
    deps.countConnections.mockResolvedValue(CONNECTION_LIMIT);
    expect(response(await exchangeForUser(USER, INPUT, deps)).body.code).toBe(
      "CONNECTION_LIMIT_REACHED"
    );
    expect(deps.exchange).not.toHaveBeenCalled();
  });
});
