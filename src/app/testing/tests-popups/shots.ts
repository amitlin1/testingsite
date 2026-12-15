"use client";
import * as React from "react";
import { deleteItemFile, uploadItemFiles } from "@/lib/api/direct-upload";
import { concurrencyLimit } from "@/lib/async";
import { ItemKeys } from "@/lib/storage/keys";
import type { DraftShot } from "@/app/lib/station-fields/evaluate";
import type { PassFailValue } from "@/app/testing/fields/PassFail";

/** The worker's verdict: pass / fail ("" until chosen) and a note. */
export type Verdict = { ok: PassFailValue; note: string };
export const emptyVerdict = (): Verdict => ({ ok: "", note: "" });

/** A photo group and its verdict. */
export type Photos = Verdict & { photos: DraftShot[] };
export const emptyPhotos = (): Photos => ({ photos: [], ok: "", note: "" });

/** The object keys of the shots that reached storage. */
export const shotKeys = (ph: Photos) => ph.photos.map((s) => s.objectKey).filter(Boolean);

/** A shot list's update: a function of the shots as they are when it runs. */
export type SetShots = (fn: (shots: DraftShot[]) => DraftShot[]) => void;

/** Every shot of the page goes through one queue, at most 3 on the wire at once: a drop of 30
 *  photos shows 30 tiles at once (uploading), and they reach storage in turn instead of opening
 *  30 transfers on the station's Wi-Fi together. Shared by all the popups and fields. */
const shotQueue = concurrencyLimit(3);

/** Where each shot that reached storage lives, by its object key — so a shot removed anywhere on
 *  screen is taken back from storage too, a route "צילום" field (FieldRow PhotoControl) included,
 *  which only holds the key. */
const landed = new Map<string, { targetId: string | number; workerId: number | null | undefined }>();

/** Take a removed shot back from storage (deleteItemFile, a soft delete). A shot this page did not
 *  upload — one restored from before a reload — goes by the item its key names (items/{id}/…), as
 *  useShotUpload.remove takes back such a shot by its target. A key that names no item (the
 *  previews' "preview") is left alone. */
export function takeBackShot(objectKey: string): void {
  const at = landed.get(objectKey);
  if (at) {
    landed.delete(objectKey);
    void deleteItemFile(at.targetId, objectKey, at.workerId);
    return;
  }
  const itemId = ItemKeys.itemIdOf(objectKey);
  if (itemId) void deleteItemFile(itemId, objectKey);
}

/**
 * A station's shots on their way to storage (browser → MinIO, uploadItemFiles), tagged by photo
 * type, stored on a target item (the item, or a box and its items in the package wizards).
 *
 * - upload: one file → its object key, or null when it did not get there (the shot then reads
 *   failed and blocks finishing: a failed upload leaves nothing in storage).
 * - pick: the shot shows at once, uploading, and settles by its previewUrl (its key, or failed).
 * - remove: a shot removed on screen is taken back from storage too (deleteItemFile) — a landed
 *   shot at once, one still uploading as soon as it lands. Otherwise the removed photo stays among
 *   the item's attachments, and at the opening an item with one can no longer be marked "did not
 *   come".
 */
export function useShotUpload(workerId: number | null | undefined, stationTypeId: number) {
  const dropped = React.useRef<Set<string>>(new Set());

  const upload = React.useCallback(async (targetId: string | number, file: File, photoType: string | null): Promise<string | null> => {
    if (photoType === null) return null;
    try {
      const [result] = await shotQueue(() => uploadItemFiles(targetId, [file], { workerId, stationTypeId, photoType }));
      if (!result?.objectKey) console.error("station photo upload failed", result?.error);
      if (result?.objectKey) landed.set(result.objectKey, { targetId, workerId });
      return result?.objectKey ?? null;
    } catch (e) {
      console.error("station photo upload failed", e);
      return null;
    }
  }, [workerId, stationTypeId]);

  const pick = React.useCallback((targetId: string | number, file: File, photoType: string | null, setShots: SetShots) => {
    const previewUrl = URL.createObjectURL(file);
    setShots((shots) => [...shots, { previewUrl, uploading: true }]);
    void upload(targetId, file, photoType).then((key) => {
      if (dropped.current.delete(previewUrl)) {
        if (key) takeBackShot(key);
        return;
      }
      setShots((shots) => shots.map((s) => (s.previewUrl === previewUrl ? { ...s, objectKey: key ?? undefined, uploading: false, failed: key == null } : s)));
    });
  }, [upload]);

  const remove = React.useCallback((targetId: string | number, shot: DraftShot | undefined) => {
    if (!shot) return;
    if (shot.objectKey) {
      // Normally in `landed`; a key from before (a reopened run) still goes, by its target.
      if (landed.has(shot.objectKey)) takeBackShot(shot.objectKey);
      else void deleteItemFile(targetId, shot.objectKey, workerId);
    } else if (shot.uploading) dropped.current.add(shot.previewUrl);
  }, [workerId]);

  return { upload, pick, remove };
}
