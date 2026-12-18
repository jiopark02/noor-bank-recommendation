import type { CronJobName, CronRunInput } from "@/lib/aiMemory";
import { errorCodeForLog } from "@/lib/errorCodeForLog";

/**
 * Recording a cron run that ended before its work started, so the monitoring
 * screen can tell a job that runs and does nothing apart from a job that does
 * not run at all.
 *
 *   skipped  the run passed the cron secret and did no work on purpose (a
 *            switch is off). Status "skipped", with the reason in stats.
 *   failed   the run could not start its work because of our configuration
 *            (a missing provider key). Status "failed", with the reason in
 *            stats and in the error column as step and code.
 *
 * A run is recorded only after the cron secret has been checked: a request
 * without it writes nothing. Without the service-role key there is nowhere to
 * write, so nothing is attempted. A failed write is logged as one line with a
 * code and never changes the run's answer; this function never throws.
 *
 * recordCronRun is injected so the routes pass the one they already import.
 */

/**
 * How long a cron_runs row is kept. Older rows are deleted, best-effort, by
 * every route that calls deleteOldCronRuns. The prune cron is one of them and
 * runs on its schedule whatever the AI memory switch and the model key say, so
 * the retention does not depend on either.
 */
export const CRON_RUNS_RETENTION_DAYS = 180;

export type UnstartedCronRun =
  | { kind: "skipped"; reason: string }
  | { kind: "failed"; reason: string };

export type RecordCronRun = (input: CronRunInput) => Promise<void>;

export async function recordUnstartedCronRun(
  deps: { recordCronRun: RecordCronRun; adminConfigured: () => boolean },
  jobName: CronJobName,
  startedAt: Date,
  run: UnstartedCronRun
): Promise<void> {
  if (!deps.adminConfigured()) return;
  try {
    await deps.recordCronRun({
      jobName,
      startedAt,
      itemsProcessed: 0,
      itemsFailed: 0,
      stats: { reason: run.reason },
      error: run.kind === "failed" ? `config code=${run.reason}` : null,
      forceFailed: run.kind === "failed",
      skipped: run.kind === "skipped",
    });
  } catch (error) {
    console.error(
      "[cron-runs] job=%s step=record code=%s",
      jobName,
      errorCodeForLog(error)
    );
  }
}
