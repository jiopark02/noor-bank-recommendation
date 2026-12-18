import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase";
import { makeHouseholdStore } from "@/lib/householdStore";
import { pruneHouseholdInvites } from "@/lib/householdInvite";
import { prunePreloginRequests } from "@/lib/preloginRateLimit";
import {
  lineFields,
  logByOutcome,
  ordinaryLine,
  outcomesWithoutReason,
} from "@/lib/outcomeLogLevel";
import { deleteOldCronRuns, recordCronRun } from "@/lib/aiMemory";
import { CRON_RUNS_RETENTION_DAYS } from "@/lib/cronRunRecord";
import { errorCodeForLog } from "@/lib/errorCodeForLog";

const isOrdinaryPruneLine = ordinaryLine(outcomesWithoutReason(["ok"]));

export const maxDuration = 60;
export const dynamic = "force-dynamic";

/**
 * GET /api/cron/prune-household-invites — deletes every expired household
 * invite through household_invites_prune_expired (src/lib/householdInvite.ts).
 *
 * The bearer check is the one the other cron routes make, and comes before
 * any client is built: CRON_SECRET unset or whitespace-only is 503, a missing
 * or different bearer is 401. Without the service-role key the answer is 503.
 * A failed call is 500.
 *
 * Nothing here decides whether an invite is usable: every read and the accept
 * function compare expires_at with the current time themselves, so a run that
 * fails or does not happen leaves expired rows stored longer and changes no
 * answer.
 *
 * The same run then deletes old rows of the per-network request limit
 * (prunePreloginRequests, src/lib/preloginRateLimit.ts). That step's outcome
 * is one log line; the answer is the invite prune's.
 *
 * Every run that reaches the prunes writes one cron_runs row with both
 * outcomes. A run refused before them (no cron secret, no service-role key)
 * writes none: without the key there is nowhere to write.
 *
 * After the record, the run deletes cron_runs rows past their retention. This
 * cron runs whatever the AI memory switch and the model key say, so old rows
 * are deleted under every such setting. A failed delete is one log line and
 * changes neither the record nor the answer.
 */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || cronSecret.trim() === "") {
    console.error("CRON_SECRET is not configured");
    return NextResponse.json(
      { error: "Cron not configured" },
      { status: 503 }
    );
  }

  const authHeader = request.headers.get("authorization") || "";
  const provided = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : "";
  if (provided !== cronSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!isSupabaseAdminConfigured()) {
    console.error("[household-prune] outcome=admin_unconfigured");
    return NextResponse.json(
      { error: "Cron not configured" },
      { status: 503 }
    );
  }

  const startedAt = new Date();
  const admin = createAdminClient();
  // A prune that ran is an info line; a failed one stays a warning. The
  // failed line's code is kept for the run's record.
  let inviteCode: string | null = null;
  const result = await pruneHouseholdInvites(makeHouseholdStore(admin), (line) => {
    const fields = lineFields(line);
    if (fields.outcome === "failed") inviteCode = fields.code ?? "none";
    logByOutcome(line, isOrdinaryPruneLine, (l) => console.warn(l));
  });

  // A second, independent job: rows of the per-network request limit whose
  // window started longer ago than the retention. It runs whatever the invite
  // prune answered, and its outcome is logged only: the claim compares the
  // window itself, so a failed run keeps rows longer and changes no answer,
  // and this route's answer stays the invite prune's.
  const prelogin = await prunePreloginRequests((fn, args) => admin.rpc(fn, args));
  if (prelogin.ok) {
    console.info(`[prelogin-prune] outcome=ok deleted=${prelogin.deleted}`);
  } else {
    console.warn(`[prelogin-prune] outcome=failed code=${prelogin.cause}`);
  }

  // One cron_runs row for the run (isolated: a failed write changes neither
  // prune nor the answer). Items count the two prunes: each that ran is
  // processed, each that failed is failed. A failed invite prune fails the
  // run, as it fails the answer; a failed request-row prune alone makes it
  // partial.
  const inviteOk = result.status === 200;
  const errors: string[] = [];
  if (!inviteOk) errors.push(`invite_prune code=${inviteCode ?? "none"}`);
  if (!prelogin.ok) errors.push(`prelogin_prune code=${prelogin.cause}`);
  try {
    await recordCronRun({
      jobName: "prune-household-invites",
      startedAt,
      itemsProcessed: (inviteOk ? 1 : 0) + (prelogin.ok ? 1 : 0),
      itemsFailed: (inviteOk ? 0 : 1) + (prelogin.ok ? 0 : 1),
      stats: {
        invitesDeleted: inviteOk ? result.body.deleted ?? null : null,
        preloginDeleted: prelogin.ok ? prelogin.deleted : null,
      },
      error: errors.length > 0 ? errors.join("; ") : null,
      forceFailed: !inviteOk,
    });
  } catch (recordError) {
    console.error(
      "[cron-runs] job=prune-household-invites step=record code=%s",
      errorCodeForLog(recordError)
    );
  }

  // cron_runs retention (isolated and best-effort; a later run deletes what
  // this one could not). It comes after the record and is not counted in it.
  try {
    const deleted = await deleteOldCronRuns(CRON_RUNS_RETENTION_DAYS);
    if (deleted > 0) {
      console.info(`[cron-runs] job=prune-household-invites step=cleanup deleted=${deleted}`);
    }
  } catch (cleanupError) {
    console.warn(
      "[cron-runs] job=prune-household-invites step=cleanup code=%s",
      errorCodeForLog(cleanupError)
    );
  }

  return NextResponse.json(result.body, { status: result.status });
}
