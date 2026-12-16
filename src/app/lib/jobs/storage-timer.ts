// The nightly storage measurement runs inside the app (src/instrumentation.ts),
// like every other background duty: nothing outside it is scheduled.
//
// THE RULE: a measurement is due when no successful one has finished since the
// most recent 02:00 Israel time. An hourly tick asks that question, so:
//   • a server running through the night measures once, between 02:00 and 03:00;
//   • a server that was down at 02:00 measures as soon as it is back, not a day late;
//   • the very first start measures at once, so the tab never waits a night.
// Two app processes on one database cannot both record a run: runJob's advisory
// lock makes the second a healthy skip.

import { prisma } from "@/lib/db";
import { JOB_NAMES } from "./jobRun";
import { measureStorageJob } from "./measure-storage";
import { isMeasurementDue } from "./storage-measurement";

const TICK_MS = 60 * 60 * 1000;
/** The first check waits a little, so it does not compete with the server's own start. */
const FIRST_RUN_MS = 60_000;

async function lastSuccessAt(): Promise<Date | null> {
  const rows = await prisma.$queryRaw<Array<{ at: Date | null }>>`
    SELECT max(finished_at) AS at FROM job_run
     WHERE job_name = ${JOB_NAMES.measureStorage} AND status = 'ok'`;
  return rows[0]?.at ?? null;
}

// On globalThis: one timer per server process, however many module copies Next makes.
type State = { started: boolean; running: boolean };
const g = globalThis as unknown as { __storageTimer?: State };
const state = (g.__storageTimer ??= { started: false, running: false });

async function tick(): Promise<void> {
  if (state.running) return;
  state.running = true;
  try {
    if (!isMeasurementDue(new Date(), await lastSuccessAt())) return;
    await measureStorageJob();
  } catch (err) {
    // A failure inside the job is already a failed job_run row; one before it
    // (MinIO unreachable) leaves none, and the health tile turns red after two
    // days without a success.
    console.error("measure-storage failed", err);
  } finally {
    state.running = false;
  }
}

/** Starts the hourly check, once per server process. */
export function startStorageTimer(): void {
  if (state.started) return;
  state.started = true;
  setTimeout(() => {
    void tick();
    setInterval(() => void tick(), TICK_MS).unref();
  }, FIRST_RUN_MS).unref();
}
