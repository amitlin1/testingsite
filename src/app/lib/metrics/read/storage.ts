// The storage tab of the tests board (dashboard/tests, tab=storage): what the
// uploaded files take. Every number on the tab is defined here once.
//
// THE SOURCE is file_objects, the registry every upload path writes: the size
// is MinIO's own, read back when an upload is confirmed (statObject), and the
// row says what the file belongs to (entity_type). Pending rows — tickets whose
// upload was never confirmed — are not files yet and are never counted.
//
//   kind      image/* → image, application/pdf → pdf, anything else → other.
//   active    status 'active': the files a reader can open.
//   deleted   status 'deleted': soft-deleted, still on disk as a MinIO version.
//   window    created_at's business day inside the board's window — "added".
//   month     created_at's business month.
//
// FILTERS: customer, shipment and item type reach a file through its item, so
// they select item attachments only (a reference image, a report or a signature
// has no item of its own). The worker filter is the uploader (created_by). The
// station, serial, status and scope filters have no meaning for a file and are
// reported as ignored by the route.
//
// DUPLICATES: live files with the same owner, the same name and the same size.
// It is a likeness, not a proof — two photos can share both by chance — which is
// why the tab says "נראים ככפילויות" and nothing here deletes anything.

import { cnt, run, str, type Built, type MetricsClient } from "./sql";
import type { BusinessDay } from "./period";
import type { MetricFilters } from "./filters";

/** The filters the storage tab honours; everything else the route reports as ignored. */
export const STORAGE_FILTERS = ["customerId", "shipmentId", "itemTypeId", "workerId"] as const;

/** The live and soft-deleted files the filters select, with their kind. $1..$4 are the filters. */
const FILES = `
  SELECT fo.status, fo.size_bytes, fo.entity_type, fo.entity_id, fo.file_name, fo.created_by, fo.created_at,
         CASE WHEN fo.content_type ILIKE 'image/%'         THEN 'image'
              WHEN fo.content_type = 'application/pdf'     THEN 'pdf'
              ELSE 'other' END AS kind
  FROM file_objects fo
  -- Compared as bigint so items' primary key serves the join. The CASE runs the
  -- cast only on an attachment whose id is all digits (and fits a bigint).
  LEFT JOIN items i ON i.item_id = CASE
    WHEN fo.entity_type = 'item_attachment' AND fo.entity_id ~ '^[0-9]{1,18}$' THEN fo.entity_id::bigint
  END
  WHERE fo.status IN ('active', 'deleted')
    AND ($1::int  IS NULL OR i.customer_id  = $1)
    AND ($2::int  IS NULL OR i.shipment_id  = $2)
    AND ($3::int  IS NULL OR i.item_type_id = $3)
    AND ($4::text IS NULL OR fo.created_by  = $4)`;

function filterParams(f: MetricFilters): unknown[] {
  return [f.customerId ?? null, f.shipmentId ?? null, f.itemTypeId ?? null, f.workerId == null ? null : String(f.workerId)];
}

/**
 * One row per (kind, source, uploader, month, status): small enough to send as
 * it is — a few hundred rows at most — and every total on the tab is a sum of
 * it, so the totals can never disagree with the breakdowns.
 */
export function buildStorageGroups(f: MetricFilters, from: BusinessDay, to: BusinessDay): Built {
  const sql = `
WITH f AS (${FILES})
SELECT f.kind,
       coalesce(f.entity_type, '')                         AS source,
       coalesce(f.created_by, '')                          AS uploader,
       to_char(business_date(f.created_at), 'YYYY-MM')     AS month,
       f.status,
       count(*)                                            AS files,
       coalesce(sum(f.size_bytes), 0)                      AS bytes,
       count(*) FILTER (WHERE business_date(f.created_at) BETWEEN $5::date AND $6::date) AS window_files,
       coalesce(sum(f.size_bytes) FILTER (WHERE business_date(f.created_at) BETWEEN $5::date AND $6::date), 0) AS window_bytes,
       count(*) FILTER (WHERE f.size_bytes = 0)            AS unsized
FROM f
GROUP BY 1, 2, 3, 4, 5`;
  return { sql, params: [...filterParams(f), from, to] };
}

export function buildStorageDuplicates(f: MetricFilters): Built {
  const sql = `
WITH f AS (${FILES})
SELECT count(*)                          AS groups,
       coalesce(sum(d.n - 1), 0)         AS extra_files,
       coalesce(sum((d.n - 1) * d.sz), 0) AS bytes
FROM (
  SELECT f.entity_type, f.entity_id, f.file_name, f.size_bytes AS sz, count(*) AS n
  FROM f
  WHERE f.status = 'active' AND f.size_bytes > 0
  GROUP BY 1, 2, 3, 4
  HAVING count(*) > 1
) d`;
  return { sql, params: filterParams(f) };
}

export type FileKind = "image" | "pdf" | "other";
export type FileStatus = "active" | "deleted";

export interface StorageGroupRow {
  kind: FileKind;
  source: string;
  uploader: string;
  month: string;
  status: FileStatus;
  files: number;
  bytes: number;
  windowFiles: number;
  windowBytes: number;
  unsized: number;
}

export interface StorageDuplicatesRow {
  groups: number;
  extraFiles: number;
  bytes: number;
}

const KINDS: readonly FileKind[] = ["image", "pdf", "other"];

export async function storageGroups(
  client: MetricsClient,
  f: MetricFilters,
  from: BusinessDay,
  to: BusinessDay,
): Promise<StorageGroupRow[]> {
  const rows = await run(client, buildStorageGroups(f, from, to));
  return rows.map((r) => ({
    kind: KINDS.includes(r.kind as FileKind) ? (r.kind as FileKind) : "other",
    source: str(r.source) ?? "",
    uploader: str(r.uploader) ?? "",
    month: str(r.month) ?? "",
    status: r.status === "deleted" ? "deleted" : "active",
    files: cnt(r.files),
    bytes: cnt(r.bytes),
    windowFiles: cnt(r.window_files),
    windowBytes: cnt(r.window_bytes),
    unsized: cnt(r.unsized),
  }));
}

export async function storageDuplicates(client: MetricsClient, f: MetricFilters): Promise<StorageDuplicatesRow> {
  const [r = {}] = await run(client, buildStorageDuplicates(f));
  return { groups: cnt(r.groups), extraFiles: cnt(r.extra_files), bytes: cnt(r.bytes) };
}
