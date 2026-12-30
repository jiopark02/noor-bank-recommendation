import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@/lib/supabase";
import { resolveRequestAuth } from "@/lib/apiAuth";
import { authRefusalResponse } from "@/lib/requestAuthRefusal";
import {
  resolveAccountLimitMode,
  storedAccountCount,
} from "@/lib/plaidAccountCounts";

export const dynamic = "force-dynamic";

/**
 * GET /api/plaid/connections — the authoritative bank-connection state for the
 * signed-in user, read from the plaid_connections table (NOT localStorage).
 *
 * The frontend uses this to decide "is a bank connected?" so that connection
 * state survives a localStorage purge (logout / shared-device cleanup / a new
 * device) instead of falsely showing "not connected".
 *
 * Identity comes ONLY from the verified Bearer JWT; the query is scoped by that
 * id. access_token is deliberately NOT selected — a live bank credential must
 * never leave the server (same principle as /api/account/export).
 *
 * Every response is marked `private, no-store`: the body names this user's
 * banks and Item ids, so neither a shared cache nor the browser may keep it.
 * The header is set here, on whatever readConnections returns, so a new return
 * path inside it cannot leave the header off. A throw escapes before this line
 * and gets Next's own error response, which carries no connection data.
 */
export async function GET(request: NextRequest) {
  const response = await readConnections(request);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

async function readConnections(request: NextRequest): Promise<NextResponse> {
  const auth = await resolveRequestAuth(request);
  if (!auth.ok) {
    return authRefusalResponse("plaid-connections", auth.cause);
  }
  const authUserId = auth.user.id;

  const supabase = createServerClient();
  const { data, error } = await supabase
    .from("plaid_connections")
    // access_token intentionally omitted — never expose a bank credential.
    .select("item_id, institution_name, status, created_at, account_count")
    .eq("user_id", authUserId)
    .order("created_at", { ascending: false });

  if (error) {
    console.error("plaid/connections: query failed:", error);
    return NextResponse.json(
      { error: "Failed to load bank connections. Please try again." },
      { status: 500 }
    );
  }

  // The screen draws the account limit from accountCount. With the limit off it
  // is sent as null, the same as an unknown count, so the screen neither
  // disables the add button nor names a number the server does not hold.
  const enforced =
    resolveAccountLimitMode(process.env.ACCOUNT_LIMIT_MODE) !== "off";
  const connections = (data ?? []).map((row) => ({
    itemId: row.item_id as string,
    institutionName: (row.institution_name as string) ?? "",
    status: row.status === "active" ? "active" : "error",
    createdAt: row.created_at as string,
    accountCount: enforced ? storedAccountCount(row.account_count) : null,
  }));

  return NextResponse.json({ success: true, connections });
}
