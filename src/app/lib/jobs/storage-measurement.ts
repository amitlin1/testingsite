// The pure half of the nightly storage measurement: its types, the arithmetic
// over a MinIO version listing, and when a measurement is due. No database, no
// MinIO — measure-storage.ts and storage-timer.ts do the I/O around these, and
// __tests__/storage-measurement.test.ts covers them.

import { addDays, businessDay, startOfBusinessDay } from "@/lib/time/civil";

export interface BucketUsage {
  bucket: string;
  /** Every version's bytes: what the bucket holds on disk. */
  bytes: number;
  /** The current versions only — the files a reader can open. */
  currentBytes: number;
  /** Objects with a current version. */
  objects: number;
  /** Versions with bytes, current or not. */
  versions: number;
  /** Delete markers: deletions whose older versions are still kept. */
  deleteMarkers: number;
}

export interface StorageMeasurement {
  measuredAt: string;
  bytes: number;
  currentBytes: number;
  objects: number;
  versions: number;
  buckets: BucketUsage[];
}

/** The version listing's entries carry these at runtime; minio's ObjectInfo type omits them. */
export interface VersionEntry {
  size?: number;
  isLatest?: boolean;
  isDeleteMarker?: boolean;
}

export function emptyUsage(bucket: string): BucketUsage {
  return { bucket, bytes: 0, currentBytes: 0, objects: 0, versions: 0, deleteMarkers: 0 };
}

/** Adds one entry of a version listing. Delete markers carry no bytes and are only counted. */
export function addVersion(usage: BucketUsage, e: VersionEntry): void {
  if (e.isDeleteMarker) {
    usage.deleteMarkers++;
    return;
  }
  const size = typeof e.size === "number" && Number.isFinite(e.size) ? e.size : 0;
  usage.versions++;
  usage.bytes += size;
  if (e.isLatest) {
    usage.objects++;
    usage.currentBytes += size;
  }
}

/** Folds a whole version listing (the tests' entry point; the job adds entry by entry). */
export function foldVersions(bucket: string, entries: Iterable<VersionEntry>): BucketUsage {
  const usage = emptyUsage(bucket);
  for (const e of entries) addVersion(usage, e);
  return usage;
}

export function sumBuckets(buckets: BucketUsage[], measuredAt: Date): StorageMeasurement {
  const sum = (k: "bytes" | "currentBytes" | "objects" | "versions") => buckets.reduce((s, b) => s + b[k], 0);
  return {
    measuredAt: measuredAt.toISOString(),
    bytes: sum("bytes"),
    currentBytes: sum("currentBytes"),
    objects: sum("objects"),
    versions: sum("versions"),
    buckets,
  };
}

/**
 * The DB server's drive, as its hourly task records it (deploy/db-server/scripts/
 * disk-space/Measure-DiskSpace.ps1). MinIO cannot report this: under Docker Desktop
 * it sees its virtual disk's ceiling, not the Windows drive that disk lives on.
 */
export interface DiskSpaceMeasurement {
  measuredAt: string;
  /** e.g. "C:" */
  drive: string;
  totalBytes: number;
  freeBytes: number;
  /** Docker's virtual disk file on that drive, when it was found. */
  dockerDiskBytes: number | null;
}

export function isDiskSpace(v: unknown): v is DiskSpaceMeasurement {
  const m = v as Partial<DiskSpaceMeasurement> | null;
  return (
    !!m &&
    typeof m.measuredAt === "string" &&
    typeof m.drive === "string" &&
    typeof m.totalBytes === "number" &&
    m.totalBytes > 0 &&
    typeof m.freeBytes === "number"
  );
}

/** job_run.detail is JSON from the database: checked before it is trusted. */
export function isMeasurement(v: unknown): v is StorageMeasurement {
  const m = v as Partial<StorageMeasurement> | null;
  return !!m && typeof m.bytes === "number" && typeof m.currentBytes === "number" && typeof m.measuredAt === "string";
}

// ---------------------------------------------------------------------------
// When
// ---------------------------------------------------------------------------

/** The hour of the night the measurement belongs to, Israel time. */
export const NIGHTLY_HOUR = 2;

/** The most recent NIGHTLY_HOUR (Israel time) at or before `now`. */
export function lastNightlySlot(now: Date): Date {
  const today = businessDay(now);
  const slotToday = new Date(startOfBusinessDay(today).getTime() + NIGHTLY_HOUR * 3600_000);
  if (slotToday.getTime() <= now.getTime()) return slotToday;
  return new Date(startOfBusinessDay(addDays(today, -1)).getTime() + NIGHTLY_HOUR * 3600_000);
}

/** Due when nothing has succeeded since the last slot — never having succeeded included. */
export function isMeasurementDue(now: Date, lastSuccessAt: Date | null): boolean {
  return lastSuccessAt === null || lastSuccessAt.getTime() < lastNightlySlot(now).getTime();
}
