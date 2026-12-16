// The storage tab: what the uploaded files take. Definitions:
// lib/metrics/read/storage.ts (the files) and lib/jobs/measure-storage.ts (the disk).
//
// The window says which files count as "added"; every other number is the
// files as they stand now. Customer, shipment, item type and worker narrow the
// files (the first three to item attachments); the rest of the board's filters
// mean nothing for a file and are reported as ignored (§5.0(1)).

import { prisma } from "@/lib/db";
import { businessDay } from "@/lib/time/civil";
import type { StorageWire } from "@/app/lib/dashboard/storage";
import { latestDiskSpace, latestStorageMeasurement } from "@/app/lib/jobs/measure-storage";
import { STORAGE_FILTERS, storageDuplicates, storageGroups } from "@/app/lib/metrics/read/storage";
import { metricsRoute } from "../../_lib/metrics-route";

const HONOURED = new Set<string>(STORAGE_FILTERS);

export const GET = metricsRoute("window", "Failed to fetch storage usage", async ({ period, filters }) => {
  const now = new Date();
  const [groups, duplicates, measurement, drive] = await Promise.all([
    storageGroups(prisma, filters, period.from, period.to),
    storageDuplicates(prisma, filters),
    latestStorageMeasurement(prisma),
    latestDiskSpace(prisma),
  ]);

  const filtered = STORAGE_FILTERS.some((name) => filters[name] != null);
  const body = {
    asOf: now.toISOString(),
    currentMonth: businessDay(now).slice(0, 7),
    groups,
    duplicates,
    disk: measurement && {
      measuredAt: measurement.measuredAt,
      bytes: measurement.bytes,
      currentBytes: measurement.currentBytes,
      objects: measurement.objects,
      versions: measurement.versions,
    },
    drive,
    filtered,
  } satisfies StorageWire;

  // `scope` is the board's default on every request, not a choice; the rest are named.
  const ignored = Object.entries(filters)
    .filter(([key, value]) => !HONOURED.has(key) && key !== "scope" && value != null && value !== false)
    .filter(([, value]) => !(Array.isArray(value) && value.length === 0))
    // The status picker arrives as a state set; the pill names it by the picker.
    .map(([key]) => `storage:${key === "states" ? "status" : key}`);

  return { body, filters, ignored };
}, { historical: true });
