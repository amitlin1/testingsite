// What the uploaded files take on MinIO's disk — the "בדיסק" number of the
// storage tab (dashboard/tests, tab=storage).
//
// file_objects knows every LIVE object and its size, so the tab sums it on every
// read. What it cannot know is what MinIO keeps besides: the bucket is versioned
// (ensureBucket), so a deleted or replaced file stays as a non-current version
// until someone purges it. Only a listing WITH versions sees those bytes, and a
// listing walks every object — fine nightly, wrong on every page load once the
// bucket holds tens of thousands of files. So it runs as a job (storage-timer.ts)
// and the tab reads the newest successful job_run's detail.
//
// Counted: every version's size. Not counted: delete markers (they carry no
// bytes), MinIO's own metadata files, and other systems' buckets on the same
// server. That is why this is a little below `du` on the data folder.

import { BUCKET, REFERENCE_BUCKET, minioClient } from "@/lib/storage/minio";
import type { MetricsClient } from "@/app/lib/metrics/read/sql";
import { JOB_NAMES, runJob, type JobOutcome } from "./jobRun";
import {
  addVersion,
  emptyUsage,
  isDiskSpace,
  isMeasurement,
  type DiskSpaceMeasurement,
  sumBuckets,
  type BucketUsage,
  type StorageMeasurement,
  type VersionEntry,
} from "./storage-measurement";

/** One bucket's usage, folded as the listing streams in: a large bucket is never held in memory. */
async function measureBucket(bucket: string): Promise<BucketUsage> {
  const usage = emptyUsage(bucket);
  // A bucket nobody has written to yet does not exist; it holds nothing.
  if (!(await minioClient.bucketExists(bucket))) return usage;
  return new Promise((resolve, reject) => {
    const stream = minioClient.listObjects(bucket, "", true, { IncludeVersion: true });
    stream.on("data", (o) => addVersion(usage, o as VersionEntry));
    stream.on("end", () => resolve(usage));
    stream.on("error", reject);
  });
}

export async function measureStorage(now: Date = new Date()): Promise<StorageMeasurement> {
  const names = [...new Set([BUCKET, REFERENCE_BUCKET])];
  return sumBuckets(await Promise.all(names.map(measureBucket)), now);
}

/**
 * One measurement as a job_run row. MinIO is listed BEFORE the job's transaction
 * opens: the listing can take a while on a large bucket and touches no table,
 * so it has no reason to hold a database connection for its length. A listing
 * that fails (MinIO unreachable) is rethrown INSIDE the job, so it is recorded
 * as a failed job_run with its error text — the health tile shows why.
 */
export async function measureStorageJob(): Promise<JobOutcome<StorageMeasurement>> {
  let measurement: StorageMeasurement | null = null;
  let listingError: unknown = null;
  try {
    measurement = await measureStorage();
  } catch (error) {
    listingError = error;
  }
  return runJob<StorageMeasurement>(JOB_NAMES.measureStorage, async () => {
    if (!measurement) throw listingError;
    return { rowsAffected: measurement.versions, detail: measurement };
  });
}

async function latestDetail(client: MetricsClient, jobName: string): Promise<unknown> {
  const rows = await client.$queryRawUnsafe<Array<{ detail: unknown }>>(
    `SELECT detail FROM job_run
      WHERE job_name = $1 AND status = 'ok' AND detail IS NOT NULL
      ORDER BY started_at DESC
      LIMIT 1`,
    jobName,
  );
  return rows[0]?.detail ?? null;
}

/** The newest successful measurement, or null when there has not been one. */
export async function latestStorageMeasurement(client: MetricsClient): Promise<StorageMeasurement | null> {
  const detail = await latestDetail(client, JOB_NAMES.measureStorage);
  return isMeasurement(detail) ? detail : null;
}

/** The DB server's drive, from its hourly task; null until the task has run once. */
export async function latestDiskSpace(client: MetricsClient): Promise<DiskSpaceMeasurement | null> {
  const detail = await latestDetail(client, JOB_NAMES.measureDiskSpace);
  if (!isDiskSpace(detail)) return null;
  const { measuredAt, drive, totalBytes, freeBytes, dockerDiskBytes } = detail;
  return { measuredAt, drive, totalBytes, freeBytes, dockerDiskBytes: typeof dockerDiskBytes === "number" ? dockerDiskBytes : null };
}
