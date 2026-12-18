import { NextRequest, NextResponse } from "next/server";
import {
  plaidClient,
  isPlaidConfigured,
  PLAID_ENVIRONMENT,
} from "@/lib/plaid";
import { readNonEmptyString, readString } from "@/lib/requestJson";
import {
  authenticateWithCause,
  countPlaidConnections,
  getActivePlaidConnectionByInstitution,
  getPlaidConnectionByItemId,
  readPlaidAccountUsage,
  storePlaidConnection,
  handlePlaidError,
} from "@/lib/plaidApiUtils";
import { countDistinctAccounts } from "@/lib/plaidAccountCounts";
import { authRefusalResponse } from "@/lib/requestAuthRefusal";
import { isPlaidTokenCryptoConfigured } from "@/lib/plaidTokenCrypto";
import { liveRevocationDeps } from "@/lib/plaidRevocation";
import {
  ACCOUNT_LIMIT,
  CONNECTION_LIMIT,
  exchangeForUser,
  INSTITUTION_NAME_MAX,
  resolveAccountLimitMode,
} from "@/lib/plaidExchange";

// Literal, because the platform reads it statically. Must equal
// PLAID_REVOKE_ROUTE_MAX_DURATION_SECONDS (plaidRevocation.ts); a test holds it.
export const maxDuration = 300;

/**
 * A fault in our configuration. Worded without "try again", as in
 * /api/plaid/relink: retrying does not change a missing key.
 */
const SERVER_FAULT_MESSAGE =
  "Something went wrong on our end. Please check back in a moment.";

/**
 * The body's institution id, cut to the institution name's cap in code points
 * (never splitting a character outside the BMP). It is read only for the
 * duplicate check before the exchange, which fails open; the stored id is
 * Plaid's own, read after the exchange. Cutting rather than refusing: by the
 * time this request arrives Link has already created the Item, and refusing
 * before the exchange would leave nothing to revoke it with.
 */
function capInstitutionId(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return Array.from(value).slice(0, INSTITUTION_NAME_MAX).join("");
}

/**
 * Exchange a Link public token and store the new connection.
 *
 * Every decision — the connection and account limits, both duplicate checks,
 * and revoking a freshly minted Item when it cannot be stored — lives in
 * plaidExchange.ts and
 * is executed by its tests. This route verifies the token, reads the body, and
 * builds the real dependencies; nothing here decides anything.
 */
export async function POST(request: NextRequest) {
  try {
    // Authentication first: whether Plaid or the token key is configured is
    // told only to a verified user. A refused token is a 401; a fault on our
    // side (Supabase configuration, a missing service-role key on a request
    // with a token, or no usable answer from the auth server) is a 503 with a
    // code. The connect flow reads every one of these as an answer sent
    // before the public token was used, so the token is kept.
    const auth = await authenticateWithCause(request);
    if (!auth.ok) {
      return authRefusalResponse("plaid-exchange-token", auth.cause);
    }

    if (!isPlaidConfigured() || !isPlaidTokenCryptoConfigured()) {
      // Refuse BEFORE the exchange, not after. Without
      // PLAID_TOKEN_ENCRYPTION_KEY the token cannot be stored, so every
      // exchange would mint an Item only to revoke it again. Checking here
      // means the failure costs nothing. The same body and code
      // /api/plaid/disconnect sends for the same condition; the name of the
      // missing setting reaches no one. The connect flow reads this code as
      // an answer sent before the token was used, so the token is kept.
      return NextResponse.json(
        { error: SERVER_FAULT_MESSAGE, code: "PLAID_CRYPTO_UNCONFIGURED" },
        { status: 503 }
      );
    }

    const { userId, body } = auth;
    const publicToken = readNonEmptyString(body, "publicToken");
    if (!publicToken) {
      return NextResponse.json(
        { error: "Public token is required" },
        { status: 400 }
      );
    }

    const outcome = await exchangeForUser(
      userId,
      {
        publicToken,
        institutionId: capInstitutionId(readString(body, "institutionId")),
        institutionName: readString(body, "institutionName"),
      },
      {
        countConnections: (id) => countPlaidConnections(id),
        accountLimitMode: resolveAccountLimitMode(process.env.ACCOUNT_LIMIT_MODE),
        readAccountUsage: (id) => readPlaidAccountUsage(id),
        countItemAccounts: async (token) => {
          const response = await plaidClient.accountsGet({ access_token: token });
          return countDistinctAccounts(response.data.accounts);
        },
        findActiveByInstitution: (id, institutionId, excludeItemId) =>
          getActivePlaidConnectionByInstitution(id, institutionId, excludeItemId),
        exchange: async (token) => {
          // No time limit, stated per call so the client's default does not
          // apply. The Item already exists at Plaid when Link hands over the
          // public token; giving up on this call while Plaid is still answering
          // would lose the only access token that can read or revoke it.
          const response = await plaidClient.itemPublicTokenExchange(
            { public_token: token },
            { timeout: 0 }
          );
          return {
            accessToken: response.data.access_token,
            itemId: response.data.item_id,
          };
        },
        itemGet: async (token) => {
          const response = await plaidClient.itemGet({ access_token: token });
          const item = response.data.item;
          return {
            institutionId: item.institution_id ?? null,
            institutionName: item.institution_name ?? null,
          };
        },
        findOwnItem: (id, itemId) => getPlaidConnectionByItemId(id, itemId),
        // The limits the store holds under its lock are the same constants the
        // exchange checks before minting.
        store: (id, token, itemId, institutionName, institutionId, accountCount, enforce) =>
          storePlaidConnection(
            id,
            token,
            itemId,
            institutionName,
            institutionId,
            CONNECTION_LIMIT,
            accountCount,
            ACCOUNT_LIMIT,
            enforce
          ),
        itemRemove: liveRevocationDeps().itemRemove,
        plaidEnvironment: PLAID_ENVIRONMENT,
      }
    );

    if (outcome.kind === "plaid_error") {
      console.error("Error exchanging token:", outcome.error);
      return handlePlaidError(outcome.error);
    }
    return NextResponse.json(outcome.body, { status: outcome.status });
  } catch (error: unknown) {
    console.error("Error exchanging token:", error);
    return handlePlaidError(error);
  }
}
