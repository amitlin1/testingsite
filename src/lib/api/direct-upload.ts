"use client";

import { ApiError, apiFetch, getJson } from "./client";
import { mapWithConcurrency } from "@/lib/async";
import {
  MAX_UPLOAD_BATCH,
  type ConfirmResponse,
  type PresignResponse,
  type UploadDescriptor,
  type UploadTicket,
} from "@/lib/directUpload/shared";
import type { ItemFile } from "@/lib/storage/contract";

/**
 * Browser side of direct-to-MinIO uploads.
 *
 * The app never sees the bytes any more: it signs a POST policy (presign), the
 * browser POSTs the file straight to MinIO, then tells the app which key landed
 * (confirm) so it can stat the object and register it. presign/confirm go
 * through apiFetch (session cookie, 401 → refresh → retry); the POST to MinIO
 * is a plain cross-origin XHR — no cookies, no custom headers, so no preflight —
 * and it is the one place we get real upload progress from.
 *
 * Contract and validation rules: src/lib/directUpload/shared.ts.
 */

export type UploadStage = "presign" | "storage" | "confirm";

export class DirectUploadError extends Error {
  constructor(
    message: string,
    readonly stage: UploadStage,
    readonly status?: number,
  ) {
    super(message);
    this.name = "DirectUploadError";
  }
}

export type ProgressFn = (loaded: number, total: number) => void;

function describeFiles(files: File[]): UploadDescriptor[] {
  return files.map((f) => ({ name: f.name, type: f.type || null, size: f.size }));
}

async function postJson<T>(url: string, body: unknown, stage: UploadStage, fallback: string): Promise<T> {
  const res = await apiFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new DirectUploadError(data?.error || fallback, stage, res.status);
  return data;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Turn MinIO's XML error into one line a user can act on. */
function storageErrorMessage(xhr: XMLHttpRequest): string {
  const code = /<Code>([^<]+)<\/Code>/.exec(xhr.responseText || "")?.[1];
  switch (code) {
    case "EntityTooLarge":
      return "הקובץ חורג מהגודל המרבי";
    case "AccessDenied":
      return "אישור ההעלאה נדחה או פג תוקפו — נסה שוב";
    default:
      return `שרת הקבצים דחה את ההעלאה (${xhr.status}${code ? ` ${code}` : ""})`;
  }
}

/**
 * POST one file to MinIO with its ticket. S3 POST rules: every field from the
 * ticket goes in verbatim and the file itself must be the LAST field.
 */
function postToStorage(ticket: UploadTicket, file: File, onProgress?: ProgressFn): Promise<void> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(ticket.fields)) form.append(key, value);
    form.append("file", file, ticket.fileName);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", ticket.url);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded, e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new DirectUploadError(storageErrorMessage(xhr), "storage", xhr.status));
    };
    // status 0: the browser could not reach MinIO at all (host/port closed, or a
    // CORS answer it refused). The host is in the message so the operator can
    // check MINIO_PUBLIC_ENDPOINT / the firewall from the error alone.
    xhr.onerror = () =>
      reject(new DirectUploadError(`לא ניתן להגיע לשרת הקבצים (${hostOf(ticket.url)})`, "storage", 0));
    xhr.onabort = () => reject(new DirectUploadError("ההעלאה בוטלה", "storage", 0));
    xhr.send(form);
  });
}

/** Steps 2 and 3 of one file: POST it to MinIO with its ticket, then confirm its key at
 *  `confirmUrl` (`body` + the upload) under the ticket's name — the name the app gave it,
 *  which the file manager may have numbered ("image (1).jpg"). A key the confirm did not
 *  accept throws its reason. */
async function storeAndConfirm(
  ticket: UploadTicket,
  file: File,
  confirm: { url: string; body: Record<string, unknown>; fallback: string },
  onProgress?: ProgressFn,
): Promise<void> {
  await postToStorage(ticket, file, onProgress);
  const answer = await postJson<ConfirmResponse>(
    confirm.url,
    { ...confirm.body, uploads: [{ objectKey: ticket.objectKey, fileName: ticket.fileName }] },
    "confirm",
    confirm.fallback,
  );
  if (!answer.confirmed.some((c) => c.objectKey === ticket.objectKey)) {
    throw new DirectUploadError(answer.failed[0]?.error ?? confirm.fallback, "confirm");
  }
}

/** A few uploads in flight at once: enough to overlap, not enough to flood a Wi-Fi link. */
const DEFAULT_CONCURRENCY = 3;

export interface ItemUploadOptions {
  workerId?: string | number | null;
  stationTypeId?: number | null;
  isGlobal?: boolean;
  photoType?: string | null;
  /** Per-file progress, indexed like `files`. */
  onProgress?: (index: number, loaded: number, total: number) => void;
  concurrency?: number;
}

export interface ItemUploadResult {
  fileName: string;
  /** Set when the file is stored AND registered; null on any failure. */
  objectKey: string | null;
  error: string | null;
}

const itemFilesBase = (itemId: number | string) =>
  `/api/items/${encodeURIComponent(String(itemId))}/files`;

/**
 * The item's active attachments, newest first. `stationTypeId` scopes them to
 * one station (its own files plus the global ones), `photoType` to one capture
 * group; without either, every file. Throws ApiError with the server's message.
 */
export async function listItemFiles(
  itemId: number | string,
  scope: { stationTypeId?: number | null; photoType?: string | null } = {},
): Promise<ItemFile[]> {
  const qs = new URLSearchParams();
  if (scope.stationTypeId != null) qs.set("stationTypeId", String(scope.stationTypeId));
  if (scope.photoType) qs.set("photoType", scope.photoType);
  const query = qs.toString();
  const url = query ? `${itemFilesBase(itemId)}?${query}` : itemFilesBase(itemId);
  try {
    return (await getJson<{ files?: ItemFile[] }>(url)).files ?? [];
  } catch (e) {
    if (e instanceof ApiError && !e.body.error) throw new ApiError(e.status, "שגיאה בטעינת קבצים", e.body);
    throw e;
  }
}

/**
 * Tickets for a whole selection, one per file (or the reason that file got none).
 * The files go in batches of up to MAX_UPLOAD_BATCH. A batch the app refuses as a
 * whole (400: one file over the size cap, a bad name) is asked for again file by
 * file, so the valid files still go and only the bad one comes back with its
 * reason. Any other refusal (no item, no session, server down) throws, as before.
 */
async function presignEach(
  files: File[],
  presign: (batch: File[]) => Promise<PresignResponse>,
): Promise<Array<UploadTicket | string>> {
  const out: Array<UploadTicket | string> = [];
  for (let start = 0; start < files.length; start += MAX_UPLOAD_BATCH) {
    const batch = files.slice(start, start + MAX_UPLOAD_BATCH);
    try {
      const answer = await presign(batch);
      batch.forEach((_, i) => out.push(answer.uploads[i] ?? "לא התקבל אישור העלאה"));
    } catch (e) {
      const refusedAsBatch = e instanceof DirectUploadError && e.stage === "presign" && e.status === 400 && batch.length > 1;
      if (!refusedAsBatch) throw e;
      const one = await mapWithConcurrency(batch, DEFAULT_CONCURRENCY, async (file): Promise<UploadTicket | string> => {
        try {
          return (await presign([file])).uploads[0] ?? "לא התקבל אישור העלאה";
        } catch (err) {
          if (err instanceof DirectUploadError && err.stage === "presign" && err.status === 400) return err.message;
          throw err;
        }
      });
      out.push(...one);
    }
  }
  return out;
}

/**
 * Upload attachments to an item. Presign is one call per batch (presignEach);
 * each file then uploads and confirms on its own, so one failure never takes
 * the rest down — the caller gets a per-file result, a file the app refused
 * (too big, bad name) included. Throws only when the presign is refused for a
 * reason that is not the files' (bad item, no session).
 */
export async function uploadItemFiles(
  itemId: number | string,
  files: File[],
  opts: ItemUploadOptions = {},
): Promise<ItemUploadResult[]> {
  if (files.length === 0) return [];
  const base = itemFilesBase(itemId);

  const tickets = await presignEach(files, (batch) => postJson<PresignResponse>(
    `${base}/presign`,
    {
      files: describeFiles(batch),
      worker_id: opts.workerId ?? null,
      station_type_id: opts.stationTypeId ?? null,
      is_global: !!opts.isGlobal,
      photo_type: opts.photoType ?? null,
    },
    "presign",
    "שגיאה בהכנת ההעלאה",
  ));

  return mapWithConcurrency(files, opts.concurrency ?? DEFAULT_CONCURRENCY, async (file, i) => {
    const ticket = tickets[i];
    if (typeof ticket === "string") return { fileName: file.name, objectKey: null, error: ticket };
    try {
      await storeAndConfirm(
        ticket,
        file,
        { url: `${base}/confirm`, body: { worker_id: opts.workerId ?? null }, fallback: "אימות ההעלאה נכשל" },
        (loaded, total) => opts.onProgress?.(i, loaded, total),
      );
      return { fileName: file.name, objectKey: ticket.objectKey, error: null };
    } catch (e) {
      return {
        fileName: file.name,
        objectKey: null,
        error: e instanceof Error ? e.message : "שגיאה בהעלאה",
      };
    }
  });
}

/** Replace the bytes behind an existing attachment key (MinIO versioning keeps the old ones). */
export async function replaceItemFile(
  itemId: number | string,
  objectKey: string,
  file: File,
  workerId: string | number | null | undefined,
  onProgress?: ProgressFn,
): Promise<void> {
  const base = itemFilesBase(itemId);
  const presign = await postJson<PresignResponse>(
    `${base}/presign`,
    { files: describeFiles([file]), worker_id: workerId ?? null, replace_key: objectKey },
    "presign",
    "שגיאה בהכנת ההחלפה",
  );
  const ticket = presign.uploads[0];
  if (!ticket) throw new DirectUploadError("לא התקבל אישור העלאה", "presign");
  await storeAndConfirm(
    ticket,
    file,
    { url: `${base}/confirm`, body: { worker_id: workerId ?? null, replaced: true }, fallback: "אימות ההחלפה נכשל" },
    onProgress,
  );
}

/**
 * Take back an attachment the worker removed on screen (a wizard's shot):
 * DELETE /api/items/[id]/files soft-deletes it — the registry row goes
 * `deleted`, MinIO keeps the version. Best-effort: false when it did not go.
 */
export async function deleteItemFile(
  itemId: number | string,
  objectKey: string,
  workerId?: string | number | null,
): Promise<boolean> {
  const qs = new URLSearchParams({ key: objectKey });
  if (workerId != null) qs.set("worker_id", String(workerId));
  try {
    const res = await apiFetch(`${itemFilesBase(itemId)}?${qs.toString()}`, { method: "DELETE" });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Upload one file into a file-manager folder ('' = root). A name already in the
 * folder is not overwritten: the app saves the file under the next free copy
 * name ("image (1).jpg"), and that name is returned. `reserved` holds the names
 * the same selection was already given — `fileManagerNamer` keeps it. Throws on
 * any failure.
 */
export async function uploadFileManagerFile(
  folderPath: string,
  file: File,
  onProgress?: ProgressFn,
  namer: FileManagerNamer = fileManagerNamer(),
): Promise<string> {
  const ticket = await namer.next(async (reserved) => {
    const presign = await postJson<PresignResponse>(
      "/api/files/upload/presign",
      { files: describeFiles([file]), path: folderPath, reserved },
      "presign",
      "שגיאה בהכנת ההעלאה",
    );
    return presign.uploads[0];
  });
  if (!ticket) throw new DirectUploadError("לא התקבל אישור העלאה", "presign");
  await storeAndConfirm(
    ticket,
    file,
    { url: "/api/files/upload/confirm", body: { path: folderPath }, fallback: "אימות ההעלאה נכשל" },
    onProgress,
  );
  return ticket.fileName;
}

/** Names one file-manager selection: presigns run one after another, each told the
 *  names the selection already got, while the uploads themselves still overlap. */
export interface FileManagerNamer {
  next(presign: (reserved: string[]) => Promise<UploadTicket | undefined>): Promise<UploadTicket | undefined>;
}

export function fileManagerNamer(): FileManagerNamer {
  const given: string[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  return {
    next(presign) {
      const run = queue.then(async () => {
        const ticket = await presign([...given]);
        if (ticket) given.push(ticket.fileName);
        return ticket;
      });
      queue = run.catch(() => undefined);
      return run;
    },
  };
}

export interface ReferenceImageInput {
  file: File;
  fileName: string;
  /** The station type the image is for. */
  stationTypeId: number;
}

export interface UploadedReferenceImage {
  objectKey: string;
  fileName: string;
  stationTypeId: number;
}

/**
 * Upload the NEW images of a reference-item form. There is no separate confirm:
 * the form save that follows carries these keys and the server verifies each
 * one before it touches the item. Throws on the first failure so the form stays
 * open with one clear message.
 */
export async function uploadReferenceImages(
  images: ReferenceImageInput[],
  referenceItemId: number | null,
  onProgress?: (index: number, loaded: number, total: number) => void,
): Promise<UploadedReferenceImage[]> {
  if (images.length === 0) return [];

  const presign = await postJson<PresignResponse>(
    "/api/settings/reference-items/images/presign",
    {
      referenceItemId,
      files: images.map((img) => ({
        name: img.fileName,
        type: img.file.type || null,
        size: img.file.size,
        stationTypeId: img.stationTypeId,
      })),
    },
    "presign",
    "שגיאה בהכנת העלאת התמונות",
  );
  if (presign.uploads.length !== images.length) {
    throw new DirectUploadError("לא התקבל אישור העלאה לכל התמונות", "presign");
  }

  await mapWithConcurrency(images, DEFAULT_CONCURRENCY, async (img, i) => {
    try {
      await postToStorage(presign.uploads[i], img.file, (loaded, total) => onProgress?.(i, loaded, total));
    } catch (e) {
      if (e instanceof DirectUploadError) {
        throw new DirectUploadError(`${img.fileName}: ${e.message}`, e.stage, e.status);
      }
      throw e;
    }
  });

  return images.map((img, i) => ({
    objectKey: presign.uploads[i].objectKey,
    fileName: img.fileName,
    stationTypeId: img.stationTypeId,
  }));
}
