import { measureStorageJob } from "@/app/lib/jobs/measure-storage";
import { cronRoute } from "../_lib/cron-route";

/**
 * POST /api/cron/measure-storage — a MANUAL operator tool. The app measures by
 * itself every night (storage-timer.ts); this runs the same measurement now, for
 * after a large cleanup, so the storage tab need not wait for the night.
 */
export const POST = cronRoute({ schemaGate: false, failure: "Failed to measure storage" }, async () => {
  const outcome = await measureStorageJob();
  return Response.json({ success: true, status: outcome.status, jobRunId: outcome.jobRunId, measurement: outcome.detail });
});
