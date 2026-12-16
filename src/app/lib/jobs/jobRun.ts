// The scheduled-job wrapper (plan §10.1) and the `job_run` audit surface (§3.9).
//
// There is no Prometheus, no Grafana and no alerting channel on the isolated
// LAN (§10.2). `job_run` inside Postgres IS the observability surface: durable,
// queryable, and carried out of the building for free by the nightly dump. Every
// scheduled endpoint therefore goes through runJob(), and every run — ok, failed
// or healthily skipped — leaves exactly one row behind.

import { hostname } from "node:os";
import type { Prisma } from "@prisma/client";
import { prisma, type TransactionClient } from "@/lib/db";
import type { JobStatus } from "./health";

/** The jobs' names: job_run.job_name, their advisory-lock keys, and their
 *  /api/cron/<name> endpoints (manual tools). All of them run inside the app,
 *  nothing outside it: release-stale-tests on a 5-minute in-app timer
 *  (stale-tests-timer.ts), the calendar at server start and on every work-hours
 *  save (calendar-sync.ts), the storage measurement nightly (storage-timer.ts);
 *  metrics-selfcheck only when called. The one exception is measure-disk-space:
 *  the DB server's own scheduled task writes it (deploy/db-server/scripts/
 *  disk-space), because only that machine can see the drive Docker's data is on. */
export const JOB_NAMES = {
  releaseStaleTests: "release-stale-tests",
  rebuildWorkCalendar: "rebuild-work-calendar",
  metricsSelfcheck: "metrics-selfcheck",
  measureStorage: "measure-storage",
  measureDiskSpace: "measure-disk-space",
} as const;

/**
 * The jobs that run on a clock, with their period. `intervalSeconds` IS the
 * period: the in-app timer (stale-tests-timer.ts) reads it, and it is the ×2 in
 * the §10.2 staleness rule the health tile applies. The work calendar is not
 * here: it is built when something changes, not on a clock, so "late" has no
 * meaning for it — its health is the calendar checks of metrics_selfcheck().
 */
export const SCHEDULED_JOBS: ReadonlyArray<{
  name: string;
  labelHe: string;
  intervalSeconds: number;
}> = [
  { name: JOB_NAMES.releaseStaleTests, labelHe: "שחרור בדיקות תקועות", intervalSeconds: 5 * 60 },
  { name: JOB_NAMES.measureStorage, labelHe: "מדידת נפח הקבצים בדיסק", intervalSeconds: 24 * 60 * 60 },
  // Red when the DB server's hourly task stopped — or was never installed.
  { name: JOB_NAMES.measureDiskSpace, labelHe: "מדידת המקום הפנוי בכונן של שרת ה־DB", intervalSeconds: 60 * 60 },
];

/** What a job body reports about the work it did. */
export interface JobResult<D extends object = object> {
  /** Business rows the run touched — job_run.rows_affected. */
  rowsAffected?: number | null;
  /** Free-form audit payload — job_run.detail. Must be JSON-serializable. */
  detail?: D | null;
}

export type JobOutcome<D extends object = object> =
  | { status: "ok"; jobRunId: string; rowsAffected: number | null; detail: D | null }
  | { status: "skipped_overlap"; jobRunId: string; rowsAffected: null; detail: null };

/**
 * The transaction budget of every job: the calendar rebuild plus one batch of
 * recomputed intervals is the longest thing any job does.
 */
export const TX_OPTIONS = { timeout: 240_000, maxWait: 5_000 } as const;

/**
 * Postgres error messages can carry a whole failing statement. job_run rows are
 * read by an operator in a terminal, and the nightly dump carries them off-site;
 * a megabyte of stack per failed run helps nobody.
 */
const ERROR_TEXT_LIMIT = 4000;

/** The advisory-lock key of a job (§10.1): two runs of one job never overlap. */
export function lockKey(jobName: string): string {
  return `job:${jobName}`;
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return text.length > ERROR_TEXT_LIMIT ? `${text.slice(0, ERROR_TEXT_LIMIT)}…[truncated]` : text;
}

/**
 * §10.2 item 5 — one structured JSON line per run. It is also the raw material
 * for the §6.4 p95 measurement, so the field names are fixed: job, run_id,
 * duration_ms, rows.
 */
function logJobRun(fields: {
  job: string;
  run_id: string | null;
  status: JobStatus;
  duration_ms: number;
  rows: number | null;
  error?: string;
}): void {
  console.log(JSON.stringify({ evt: "job_run", ...fields }));
}

/**
 * Write ONE complete job_run row on the given client.
 *
 * `durationMs` is a measured elapsed time, not a clock reading: started_at is
 * derived from the database's own now() so the audit trail stays on the DB clock
 * (§7.5), while Node contributes only the interval it timed. now() rather than
 * clock_timestamp() precisely because it is frozen — both ends of the row are
 * anchored to the same instant, so finished_at - started_at is exactly
 * durationMs.
 */
async function recordJobRun(
  client: TransactionClient | typeof prisma,
  args: {
    jobName: string;
    status: Exclude<JobStatus, "running">;
    durationMs: number;
    rowsAffected?: number | null;
    detail?: object | null;
    errorText?: string | null;
  },
): Promise<string> {
  const rows = await client.$queryRaw<{ job_run_id: bigint }[]>`
    INSERT INTO job_run (job_name, started_at, finished_at, status, rows_affected, detail, error_text, host)
    VALUES (${args.jobName},
            now() - (${args.durationMs}::numeric * interval '1 millisecond'),
            now(),
            ${args.status},
            ${args.rowsAffected ?? null},
            ${(args.detail ?? null) as Prisma.InputJsonValue | null}::jsonb,
            ${args.errorText ?? null},
            ${hostname()})
    RETURNING job_run_id`;
  return rows[0].job_run_id.toString();
}

async function startJobRun(tx: TransactionClient, jobName: string): Promise<string> {
  const rows = await tx.$queryRaw<{ job_run_id: bigint }[]>`
    INSERT INTO job_run (job_name, status, host) VALUES (${jobName}, 'running', ${hostname()})
    RETURNING job_run_id`;
  return rows[0].job_run_id.toString();
}

async function finishJobRun(
  tx: TransactionClient,
  jobRunId: string,
  status: Exclude<JobStatus, "running">,
  result?: JobResult<object> | null,
): Promise<void> {
  // clock_timestamp(), not now(): now() is the TRANSACTION timestamp and is
  // frozen for the whole run, so finished_at would equal started_at on every row
  // and job_run could never answer "how long did it take". clock_timestamp()
  // advances, making finished_at - started_at the real in-transaction duration.
  await tx.$executeRaw`
    UPDATE job_run
       SET finished_at = clock_timestamp(), status = ${status},
           rows_affected = ${result?.rowsAffected ?? null},
           detail = ${(result?.detail ?? null) as Prisma.InputJsonValue | null}::jsonb
     WHERE job_run_id = ${BigInt(jobRunId)}`;
}

/**
 * Run one scheduled job under the §10.1 contract.
 *
 * ONE transaction, always. pg_try_advisory_xact_lock releases at its end, and a
 * lock taken outside a transaction would be a no-op: Prisma over a plain Pool
 * autocommits every statement that is not inside $transaction, so the session
 * that took the lock is handed straight back to the pool.
 *
 * A LOST RACE IS NOT AN ERROR. The overlapping run returns status
 * "skipped_overlap" (a manual /api/cron call answers it with HTTP 200): two
 * processes on one database, or a manual call during a timer run, is a healthy
 * no-op, not a failure for the health tile to report.
 *
 * A FAILURE IS RECORDED OUTSIDE THE TRANSACTION. Marking the row 'failed' inside
 * it and then rethrowing would roll that row back together with the work — the
 * one outcome that must never be invisible would be the only one leaving no
 * trace. The failed row is therefore written afterwards on the base client,
 * which is also why job_run carries no FK into anything a job touches.
 *
 * The 'running' row is not externally observable (it commits already finished);
 * that is inherent in the single-transaction rule and is fine — job_run answers
 * "when did this last succeed", not "is it running right now".
 */
export async function runJob<D extends object = object>(
  jobName: string,
  fn: (tx: TransactionClient) => Promise<JobResult<D> | void>,
): Promise<JobOutcome<D>> {
  const startedAtMs = Date.now();
  try {
    const outcome = await prisma.$transaction(async (tx) => {
      const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtextextended(${lockKey(jobName)}, 0)) AS locked`;
      const jobRunId = await startJobRun(tx, jobName);

      if (!locked) {
        await finishJobRun(tx, jobRunId, "skipped_overlap");
        return { status: "skipped_overlap" as const, jobRunId, rowsAffected: null, detail: null };
      }

      const result = (await fn(tx)) ?? {};
      await finishJobRun(tx, jobRunId, "ok", result);
      return {
        status: "ok" as const,
        jobRunId,
        rowsAffected: result.rowsAffected ?? null,
        detail: result.detail ?? null,
      };
    }, TX_OPTIONS);

    logJobRun({
      job: jobName,
      run_id: outcome.jobRunId,
      status: outcome.status,
      duration_ms: Date.now() - startedAtMs,
      rows: outcome.rowsAffected,
    });
    return outcome as JobOutcome<D>;
  } catch (error) {
    const durationMs = Date.now() - startedAtMs;
    const text = errorText(error);
    let jobRunId: string | null = null;
    try {
      jobRunId = await recordJobRun(prisma, {
        jobName,
        status: "failed",
        durationMs,
        errorText: text,
      });
    } catch (recordError) {
      // The DB is the audit surface; when it cannot even take the failure row,
      // the job's own error is still the one worth propagating.
      console.error(`[jobRun] could not record the failure of ${jobName}:`, recordError);
    }
    logJobRun({
      job: jobName,
      run_id: jobRunId,
      status: "failed",
      duration_ms: durationMs,
      rows: null,
      error: text,
    });
    throw error;
  }
}
