import { NextRequest, NextResponse } from "next/server";
import {
  plaidClient,
  PLAID_PRODUCTS,
  PLAID_OPTIONAL_PRODUCTS,
  PLAID_COUNTRY_CODES,
  PLAID_TRANSACTIONS_DAYS_REQUESTED,
  isPlaidConfigured,
} from "@/lib/plaid";
import {
  authenticateWithCause,
  countPlaidConnections,
  handlePlaidError,
  readPlaidAccountUsage,
} from "@/lib/plaidApiUtils";
import { authRefusalResponse } from "@/lib/requestAuthRefusal";
import { resolvePlaidWebhookUrl } from "@/lib/plaidWebhookConfig";
import {
  linkAccountLimitRefusal,
  linkLimitRefusal,
  resolveAccountLimitMode,
} from "@/lib/plaidExchange";
import { createAdminClient } from "@/lib/supabase";
import {
  claimLinkTokenIssue,
  linkTokenClaimRefusal,
  resolveLinkTokenLimitMode,
} from "@/lib/plaidLinkTokenLimit";

export async function POST(request: NextRequest) {
  try {
    // Authentication first: whether Plaid is configured is told only to a
    // verified user. A refused token is a 401; a fault on our side (Supabase
    // configuration, a missing service-role key on a request with a token, or
    // no usable answer from the auth server) is a 503 with a code.
    const auth = await authenticateWithCause(request);
    if (!auth.ok) {
      return authRefusalResponse("plaid-create-link-token", auth.cause);
    }

    // Check if Plaid is configured. The caller is shown a plain sentence (the
    // bank-link button displays it to the user); what to fix goes to the
    // server log only, and the line names no user. The code says Plaid alone:
    // this route does not need the token encryption key, so it does not check
    // it, unlike the routes that answer PLAID_CRYPTO_UNCONFIGURED.
    if (!isPlaidConfigured()) {
      console.error(
        "[plaid-link-token] refused=plaid_unconfigured: set PLAID_CLIENT_ID and PLAID_SECRET, and a recognized PLAID_ENV"
      );
      return NextResponse.json(
        {
          error:
            "Bank connections aren't available right now. Please try again later.",
          code: "PLAID_UNCONFIGURED",
        },
        { status: 503 }
      );
    }

    const { userId } = auth;

    // Refuse before Link opens when the user is already at the connection
    // limit. Fails open on a failed count; exchange-token re-checks and fails
    // closed.
    const refusal = linkLimitRefusal(await countPlaidConnections(userId));
    if (refusal) {
      return NextResponse.json(refusal.body, { status: refusal.status });
    }

    // The account limit. A failed read lets Link open here too, but a count
    // that is not known (a bank with none recorded) refuses with 503, as the
    // exchange would. ACCOUNT_LIMIT_MODE set to exactly "off" skips it.
    if (resolveAccountLimitMode(process.env.ACCOUNT_LIMIT_MODE) !== "off") {
      const accountRefusal = linkAccountLimitRefusal(await readPlaidAccountUsage(userId));
      if (accountRefusal) {
        return NextResponse.json(accountRefusal.body, { status: accountRefusal.status });
      }
    }

    // The per-user issue limit, decided by the database right before Plaid is
    // asked; after the two limit checks, so a refusal there uses no issue.
    // Fails closed: a claim that cannot be made answers 503 and Plaid is not
    // called. PLAID_LINK_TOKEN_LIMIT_MODE set to exactly "off" skips it.
    if (resolveLinkTokenLimitMode(process.env.PLAID_LINK_TOKEN_LIMIT_MODE) !== "off") {
      // createAdminClient() runs inside the claim, so a client that cannot be
      // built is a failed claim (503, cause=throw) rather than a 500.
      const result = await claimLinkTokenIssue(
        (fn, args) => createAdminClient().rpc(fn, args),
        userId
      );
      const claimRefusal = linkTokenClaimRefusal(result.claim);
      if (claimRefusal) {
        if (result.claim === "held") {
          console.info(`[plaid-link-token] user_id=${userId} refused=issue_limit`);
        } else if (result.claim === "error") {
          // The cause is a fixed label or the error's code only (see
          // claimLinkTokenIssue); the error's text is never logged.
          console.error(
            `[plaid-link-token] user_id=${userId} refused=issue_check_failed cause=${result.cause}`
          );
        }
        return NextResponse.json(claimRefusal.body, {
          status: claimRefusal.status,
        });
      }
    }

    // Registers /api/plaid/webhook on the new Item. Unset -> field omitted.
    const webhook = resolvePlaidWebhookUrl(process.env.PLAID_WEBHOOK_URL);

    // Create a link token for the user
    // Note: redirect_uri is optional and only needed for OAuth institutions in production
    const response = await plaidClient.linkTokenCreate({
      user: {
        client_user_id: userId,
      },
      client_name: "Noor",
      products: PLAID_PRODUCTS,
      optional_products: PLAID_OPTIONAL_PRODUCTS,
      country_codes: PLAID_COUNTRY_CODES,
      language: "en",
      // Fixed at Item creation; a server constant, never taken from the request.
      transactions: { days_requested: PLAID_TRANSACTIONS_DAYS_REQUESTED },
      ...(webhook ? { webhook } : {}),
    });

    return NextResponse.json({
      success: true,
      linkToken: response.data.link_token,
      expiration: response.data.expiration,
    });
  } catch (error: unknown) {
    console.error("Error creating link token:", error);
    return handlePlaidError(error);
  }
}
