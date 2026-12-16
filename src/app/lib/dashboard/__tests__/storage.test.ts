import { test } from "node:test";
import assert from "node:assert/strict";
import { adaptStorage, driveTone, monthsBetween, sourceGroup, type StorageGroupWire, type StorageWire } from "../storage";

const g = (p: Partial<StorageGroupWire>): StorageGroupWire => ({
  kind: "image",
  source: "item_attachment",
  uploader: "7",
  month: "2026-12",
  status: "active",
  files: 1,
  bytes: 100,
  windowFiles: 0,
  windowBytes: 0,
  unsized: 0,
  ...p,
});

const wire = (groups: StorageGroupWire[], extra: Partial<StorageWire> = {}): StorageWire => ({
  asOf: "2026-12-16T10:00:00Z",
  currentMonth: "2026-12",
  groups,
  duplicates: { groups: 0, extraFiles: 0, bytes: 0 },
  disk: null,
  drive: null,
  filtered: false,
  ...extra,
});

test("the totals are sums of the groups, deleted files kept apart", () => {
  const v = adaptStorage(
    wire([
      g({ bytes: 100, files: 2, windowBytes: 40, windowFiles: 1 }),
      g({ kind: "pdf", source: "item_report", bytes: 50, windowBytes: 50, windowFiles: 1 }),
      g({ status: "deleted", bytes: 30 }),
    ]),
  );
  assert.deepEqual(v.active, { files: 3, bytes: 150 });
  assert.deepEqual(v.deleted, { files: 1, bytes: 30 });
  assert.deepEqual(v.window, { files: 2, bytes: 90, image: 40, pdf: 50 });
  assert.deepEqual(v.kinds.map((k) => [k.kind, k.bytes]), [["image", 100], ["pdf", 50]]);
});

test("each kind breaks down by source, the three signatures as one, largest first", () => {
  const v = adaptStorage(
    wire([
      g({ kind: "image", source: "shipment_signature", bytes: 5 }),
      g({ kind: "image", source: "item_report_signature", bytes: 6 }),
      g({ kind: "image", source: "reference_item_image", bytes: 20 }),
    ]),
  );
  const image = v.kinds.find((k) => k.kind === "image")!;
  assert.deepEqual(image.sources.map((s) => [s.label, s.bytes, s.files]), [["תמונות ייחוס", 20, 1], ["חתימות", 11, 2]]);
  assert.equal(sourceGroup("").label, "ללא שיוך");
});

test("uploaders are ordered by bytes", () => {
  const v = adaptStorage(wire([g({ uploader: "7", bytes: 10 }), g({ uploader: "9", bytes: 30 }), g({ uploader: "7", bytes: 5 })]));
  assert.deepEqual(v.byUploader.map((u) => [u.key, u.bytes]), [["9", 30], ["7", 15]]);
});

test("the month chart runs to the current month and fills the empty months", () => {
  const v = adaptStorage(wire([g({ month: "2026-09", bytes: 10 }), g({ month: "2026-12", kind: "pdf", bytes: 4 })]));
  assert.deepEqual(v.byMonth.map((m) => m.month), ["2026-09", "2026-10", "2026-11", "2026-12"]);
  assert.equal(v.byMonth[1].image + v.byMonth[1].pdf, 0);
  assert.equal(v.byMonth[3].pdf, 4);
  assert.deepEqual(monthsBetween("2025-11", "2026-02"), ["2025-11", "2025-12", "2026-01", "2026-02"]);
  // Twelve months at most.
  assert.equal(adaptStorage(wire([g({ month: "2024-01" })])).byMonth.length, 12);
});

test("the disk splits what the live files do not explain: deleted files first, then older versions", () => {
  const disk = { measuredAt: "2026-12-16T00:00:00Z", bytes: 200, currentBytes: 160, objects: 3, versions: 5 };
  const v = adaptStorage(wire([g({ bytes: 150 }), g({ status: "deleted", bytes: 30 })], { disk }));
  assert.equal(v.disk?.onlyOnDisk, 50);
  assert.equal(v.disk?.deletedPart, 30);
  assert.equal(v.disk?.versionsPart, 20);
});

test("the disk is the whole system's: not shown under a filter, and never negative", () => {
  const disk = { measuredAt: "2026-12-16T00:00:00Z", bytes: 100, currentBytes: 100, objects: 1, versions: 1 };
  assert.equal(adaptStorage(wire([g({ bytes: 150 })], { disk, filtered: true })).disk, null);
  assert.equal(adaptStorage(wire([g({ bytes: 150 })], { disk })).disk?.onlyOnDisk, 0);
});

test("the drive: its free share, and amber under 15% free, red under 5%", () => {
  assert.equal(driveTone(0.5), "ok");
  assert.equal(driveTone(0.15), "ok");
  assert.equal(driveTone(0.149), "low");
  assert.equal(driveTone(0.049), "critical");
  const drive = { measuredAt: "2026-12-16T09:30:00Z", drive: "C:", totalBytes: 1000, freeBytes: 100, dockerDiskBytes: 300 };
  const v = adaptStorage(wire([g({})], { drive }));
  assert.equal(v.drive?.freeShare, 0.1);
  assert.equal(v.drive?.tone, "low");
  assert.equal(v.drive?.stale, false);
});

test("the drive is the whole system's: shown under a filter too, and stale after three silent hours", () => {
  const drive = { measuredAt: "2026-12-16T06:30:00Z", drive: "C:", totalBytes: 1000, freeBytes: 600, dockerDiskBytes: null };
  const v = adaptStorage(wire([g({})], { drive, filtered: true }));
  assert.equal(v.drive?.tone, "ok");
  assert.equal(v.drive?.stale, true); // asOf is 10:00, 3.5 hours later
  assert.equal(adaptStorage(wire([g({})])).drive, null);
});
