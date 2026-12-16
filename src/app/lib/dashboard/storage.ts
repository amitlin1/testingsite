// The storage tab's wire shape (GET /api/dashboard/tests/storage) and the one
// adapter that turns it into what the tab draws. Client-safe, and pure, so every
// total the tab shows is tested here (__tests__/storage.test.ts).
//
// The server sends GROUPS — one row per kind × source × uploader × month ×
// status — and every number on the tab is a sum of them. A total can therefore
// never disagree with the breakdown drawn under it.

export type FileKind = "image" | "pdf" | "other";

export interface StorageGroupWire {
  kind: FileKind;
  /** file_objects.entity_type; "" when the row has none. */
  source: string;
  /** file_objects.created_by: a worker number, a username, or "" for none. */
  uploader: string;
  /** YYYY-MM, the business month of the upload. */
  month: string;
  status: "active" | "deleted";
  files: number;
  bytes: number;
  /** Uploaded inside the board's window. */
  windowFiles: number;
  windowBytes: number;
  /** Rows registered with size 0 — files the sums cannot see. */
  unsized: number;
}

/** The newest successful nightly measurement of MinIO (jobs/measure-storage.ts). */
export interface StorageDiskWire {
  measuredAt: string;
  /** Every version's bytes. */
  bytes: number;
  /** Current versions only. */
  currentBytes: number;
  objects: number;
  versions: number;
}

/** The Windows drive Docker's data is on, on the DB server — the space that can run out. */
export interface StorageDriveWire {
  measuredAt: string;
  drive: string;
  totalBytes: number;
  freeBytes: number;
  dockerDiskBytes: number | null;
}

export interface StorageWire {
  asOf: string;
  /** YYYY-MM of today's business day: the month chart ends there. */
  currentMonth: string;
  groups: StorageGroupWire[];
  duplicates: { groups: number; extraFiles: number; bytes: number };
  disk: StorageDiskWire | null;
  /** The DB server's drive (its hourly task); null until the task has run once. */
  drive: StorageDriveWire | null;
  /** A customer / shipment / item-type / worker filter narrowed the files. */
  filtered: boolean;
}

// ---------------------------------------------------------------------------

export interface Tally {
  files: number;
  bytes: number;
}

export interface StorageSlice extends Tally {
  key: string;
  label: string;
}

export interface KindSlice extends StorageSlice {
  kind: FileKind;
  /** Where this kind's bytes came from, largest first. */
  sources: StorageSlice[];
}

export interface MonthBar {
  /** YYYY-MM */
  month: string;
  image: number;
  pdf: number;
  other: number;
  files: number;
}

export interface StorageView {
  asOf: string;
  filtered: boolean;
  active: Tally;
  deleted: Tally;
  /** Added inside the board's window (live files). */
  window: Tally & { image: number; pdf: number };
  unsized: number;
  kinds: KindSlice[];
  byUploader: StorageSlice[];
  byMonth: MonthBar[];
  duplicates: { groups: number; extraFiles: number; bytes: number };
  /** null: not measured yet, or a filter is on (the disk is the whole system's). */
  disk:
    | (StorageDiskWire & {
        /** What the disk holds beyond the live files. */
        onlyOnDisk: number;
        /** …of which: files deleted in the app. */
        deletedPart: number;
        /** …and the rest: older versions of replaced files, and objects no row records (unconfirmed uploads). */
        versionsPart: number;
      })
    | null;
  /** The whole system's drive: shown under any filter. */
  drive:
    | (StorageDriveWire & {
        /** freeBytes / totalBytes, 0..1. */
        freeShare: number;
        tone: DriveTone;
        /** The hourly task has not reported for DRIVE_STALE_HOURS: the numbers are old. */
        stale: boolean;
      })
    | null;
}

/** ok above LOW, low under it, critical under CRITICAL (shares of the drive left free). */
export type DriveTone = "ok" | "low" | "critical";
export const DRIVE_LOW_FREE = 0.15;
export const DRIVE_CRITICAL_FREE = 0.05;
/** Three missed hourly runs. */
export const DRIVE_STALE_HOURS = 3;

export function driveTone(freeShare: number): DriveTone {
  return freeShare < DRIVE_CRITICAL_FREE ? "critical" : freeShare < DRIVE_LOW_FREE ? "low" : "ok";
}

export const KIND_LABEL: Record<FileKind, string> = { image: "תמונות", pdf: "PDF", other: "אחר" };
const KIND_ORDER: readonly FileKind[] = ["image", "pdf", "other"];

/** Signatures of three kinds read as one: on the ring they are a sliver each. */
const SOURCE_GROUP: Record<string, { key: string; label: string }> = {
  item_attachment: { key: "item_attachment", label: "קבצים מצורפים לפריט" },
  reference_item_image: { key: "reference_item_image", label: "תמונות ייחוס" },
  item_report: { key: "item_report", label: "דוחות פריט" },
  file_manager: { key: "file_manager", label: "ניהול קבצים" },
  report_logo: { key: "report_logo", label: "לוגו לדוחות" },
  item_report_signature: { key: "signatures", label: "חתימות" },
  shipment_signature: { key: "signatures", label: "חתימות" },
  shipment_history_signature: { key: "signatures", label: "חתימות" },
};

export function sourceGroup(source: string): { key: string; label: string } {
  return SOURCE_GROUP[source] ?? (source ? { key: source, label: source } : { key: "", label: "ללא שיוך" });
}

/** Months from `first` to `last`, both YYYY-MM, inclusive. */
export function monthsBetween(first: string, last: string): string[] {
  const out: string[] = [];
  let [y, m] = first.split("-").map(Number);
  const [ly, lm] = last.split("-").map(Number);
  if (!y || !m || !ly || !lm) return out;
  while (y < ly || (y === ly && m <= lm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

/** The month chart's reach: the last MONTHS_SHOWN months, ending at the current one. */
export const MONTHS_SHOWN = 12;

function add(t: Tally, files: number, bytes: number): void {
  t.files += files;
  t.bytes += bytes;
}

function sorted(map: Map<string, StorageSlice>): StorageSlice[] {
  return [...map.values()].sort((a, b) => b.bytes - a.bytes || a.label.localeCompare(b.label, "he"));
}

export function adaptStorage(wire: StorageWire): StorageView {
  const currentMonth = wire.currentMonth;
  const active: Tally = { files: 0, bytes: 0 };
  const deleted: Tally = { files: 0, bytes: 0 };
  const window = { files: 0, bytes: 0, image: 0, pdf: 0 };
  let unsized = 0;
  const kindTally = new Map<FileKind, Tally>(KIND_ORDER.map((k) => [k, { files: 0, bytes: 0 }]));
  const kindSources = new Map<FileKind, Map<string, StorageSlice>>(KIND_ORDER.map((k) => [k, new Map()]));
  const uploaders = new Map<string, StorageSlice>();
  const months = new Map<string, MonthBar>();

  for (const g of wire.groups) {
    if (g.status === "deleted") {
      add(deleted, g.files, g.bytes);
      continue;
    }
    add(active, g.files, g.bytes);
    unsized += g.unsized;
    window.files += g.windowFiles;
    window.bytes += g.windowBytes;
    if (g.kind === "image") window.image += g.windowBytes;
    if (g.kind === "pdf") window.pdf += g.windowBytes;

    add(kindTally.get(g.kind)!, g.files, g.bytes);
    const src = sourceGroup(g.source);
    const bySource = kindSources.get(g.kind)!;
    const slice = bySource.get(src.key) ?? { key: src.key, label: src.label, files: 0, bytes: 0 };
    add(slice, g.files, g.bytes);
    bySource.set(src.key, slice);

    const who = uploaders.get(g.uploader) ?? { key: g.uploader, label: g.uploader, files: 0, bytes: 0 };
    add(who, g.files, g.bytes);
    uploaders.set(g.uploader, who);

    const bar = months.get(g.month) ?? { month: g.month, image: 0, pdf: 0, other: 0, files: 0 };
    bar[g.kind] += g.bytes;
    bar.files += g.files;
    months.set(g.month, bar);
  }

  const kinds: KindSlice[] = KIND_ORDER.map((kind) => ({
    kind,
    key: kind,
    label: KIND_LABEL[kind],
    ...kindTally.get(kind)!,
    sources: sorted(kindSources.get(kind)!),
  })).filter((k) => k.files > 0);

  const first = [...months.keys()].filter((m) => m <= currentMonth).sort()[0];
  const reach = monthsBetween(first ?? currentMonth, currentMonth).slice(-MONTHS_SHOWN);
  const byMonth = reach.map((month) => months.get(month) ?? { month, image: 0, pdf: 0, other: 0, files: 0 });

  let disk: StorageView["disk"] = null;
  if (wire.disk && !wire.filtered) {
    const onlyOnDisk = Math.max(0, wire.disk.bytes - active.bytes);
    const deletedPart = Math.min(deleted.bytes, onlyOnDisk);
    disk = { ...wire.disk, onlyOnDisk, deletedPart, versionsPart: onlyOnDisk - deletedPart };
  }

  let drive: StorageView["drive"] = null;
  if (wire.drive && wire.drive.totalBytes > 0) {
    const freeShare = Math.min(1, Math.max(0, wire.drive.freeBytes / wire.drive.totalBytes));
    const age = Date.parse(wire.asOf) - Date.parse(wire.drive.measuredAt);
    drive = { ...wire.drive, freeShare, tone: driveTone(freeShare), stale: age > DRIVE_STALE_HOURS * 3600_000 };
  }

  return {
    asOf: wire.asOf,
    filtered: wire.filtered,
    drive,
    active,
    deleted,
    window,
    unsized,
    kinds,
    byUploader: sorted(uploaders),
    byMonth,
    duplicates: wire.duplicates,
    disk,
  };
}
