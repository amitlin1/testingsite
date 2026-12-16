import { test } from "node:test";
import assert from "node:assert/strict";
import {
  foldVersions,
  isDiskSpace,
  isMeasurement,
  isMeasurementDue,
  lastNightlySlot,
  sumBuckets,
} from "../storage-measurement";

test("a version listing: every version's bytes on disk, the current ones apart, markers carry nothing", () => {
  const u = foldVersions("b", [
    { size: 100, isLatest: true }, // a file
    { size: 40, isLatest: false }, // its older version
    { isDeleteMarker: true, isLatest: true }, // a deleted file's marker…
    { size: 30, isLatest: false }, // …and the bytes it still keeps
  ]);
  assert.deepEqual(u, { bucket: "b", bytes: 170, currentBytes: 100, objects: 1, versions: 3, deleteMarkers: 1 });
});

test("an entry with no size counts as a version of zero bytes", () => {
  const u = foldVersions("b", [{ isLatest: true }, { size: Number.NaN, isLatest: false }]);
  assert.equal(u.bytes, 0);
  assert.equal(u.versions, 2);
  assert.equal(u.objects, 1);
});

test("the buckets add up into one measurement", () => {
  const at = new Date("2026-12-16T00:00:00Z");
  const m = sumBuckets([foldVersions("a", [{ size: 5, isLatest: true }]), foldVersions("r", [{ size: 7, isLatest: false }])], at);
  assert.equal(m.bytes, 12);
  assert.equal(m.currentBytes, 5);
  assert.equal(m.objects, 1);
  assert.equal(m.versions, 2);
  assert.equal(m.measuredAt, at.toISOString());
  assert.ok(isMeasurement(m));
  assert.ok(!isMeasurement(null));
  assert.ok(!isMeasurement({ bytes: "12" }));
});

// Israel is UTC+2 in December: 02:00 there is 00:00Z.
test("the last nightly slot is today's 02:00 Israel time once it has passed, else yesterday's", () => {
  assert.equal(lastNightlySlot(new Date("2026-12-16T09:00:00Z")).toISOString(), "2026-12-16T00:00:00.000Z");
  assert.equal(lastNightlySlot(new Date("2026-12-16T00:00:00Z")).toISOString(), "2026-12-16T00:00:00.000Z");
  // 01:30 Israel: before tonight's slot.
  assert.equal(lastNightlySlot(new Date("2026-12-15T23:30:00Z")).toISOString(), "2026-12-15T00:00:00.000Z");
  // Summer, UTC+3: 02:00 Israel is 23:00Z the day before.
  assert.equal(lastNightlySlot(new Date("2026-07-01T12:00:00Z")).toISOString(), "2026-06-30T23:00:00.000Z");
});

test("a measurement is due when none succeeded since the last slot, or ever", () => {
  const now = new Date("2026-12-16T09:00:00Z");
  assert.equal(isMeasurementDue(now, null), true);
  assert.equal(isMeasurementDue(now, new Date("2026-12-15T22:00:00Z")), true); // before tonight's 02:00
  assert.equal(isMeasurementDue(now, new Date("2026-12-16T00:05:00Z")), false); // 02:05 tonight
});

test("a disk-space row is trusted only with a drive, a positive size and a free count", () => {
  const ok = { measuredAt: "2026-12-16T09:53:10Z", drive: "C:", totalBytes: 505504854016, freeBytes: 107128184832, dockerDiskBytes: null };
  assert.ok(isDiskSpace(ok));
  assert.ok(!isDiskSpace({ ...ok, totalBytes: 0 }));
  assert.ok(!isDiskSpace({ ...ok, freeBytes: "1" }));
  assert.ok(!isDiskSpace(null));
});
