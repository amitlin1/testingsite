import { NextResponse } from 'next/server';
import { contentTypeOf, parseUploadDescriptors, type PresignResponse } from '@/lib/directUpload/shared';
import { FileManagerKeys } from '@/lib/storage/keys';
import { listFolder } from '@/lib/storage';
import { claimPendingKey } from '@/lib/file-registry';
import { MAX_FILE_SIZE, MAX_FILE_SIZE_MB, PRESIGN_EXPIRY_SECONDS, issueTicket } from '@/lib/directUpload/server';
import { readJsonObject } from '@/lib/http/request';
import { errorResponse } from '@/lib/http/errors';
import { assertManagerPath } from '@/lib/storage/file-manager';
import { withPerm } from '@/lib/auth/withAuth';
import { ACCESS } from '@/lib/auth/roles';

export const runtime = 'nodejs';

/** How far the numbering goes before giving up ("image (999).jpg"). */
const MAX_COPY_NUMBER = 999;

/**
 * POST /api/files/upload/presign — file manager, step 1 of a direct upload.
 *
 * Body (JSON): { files: [{ name, type, size }], path: "folder/sub/" | "" }
 *
 * Keys are `{path}{name}`, the user's own file names. A name already in the
 * folder is never overwritten: the file gets the next free copy name, as a file
 * explorer numbers them ("image.jpg" → "image (1).jpg"). Phones name photos
 * alike, so this is the common case, not an edge.
 *
 * Free = not in the folder now (one listing of it) AND claimed here: each name
 * is held by a pending registry row (claimPendingKey) from this moment, so an
 * upload still on its way — of this selection, another drop, another user —
 * keeps its name, and two uploads never get one key. ../confirm flips the row
 * to active; an upload that never lands frees its name when its ticket expires.
 * The ticket's `fileName` is the name the file is saved under.
 */

export const POST = withPerm(ACCESS.files, async function POST(request: Request) {
  try {
    const body = await readJsonObject(request, 'גוף הבקשה אינו JSON תקין');

    const folder = FileManagerKeys.normalizeFolder(body.path);
    if (!folder.ok) {
      return NextResponse.json({ error: folder.error }, { status: 400 });
    }
    assertManagerPath(folder.path);
    const parsed = parseUploadDescriptors(body.files, MAX_FILE_SIZE, MAX_FILE_SIZE_MB);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }
    const badName = parsed.files.find((f) => !FileManagerKeys.validName(f.name));
    if (badName) {
      return NextResponse.json({ error: `שם הקובץ ${badName.name} אינו תקין` }, { status: 400 });
    }

    // What the folder holds now: one listing, not a lookup per candidate name.
    const inFolder = new Set(
      (await listFolder(folder.path)).filter((e) => !e.isFolder).map((e) => e.key),
    );
    const staleBefore = new Date(Date.now() - PRESIGN_EXPIRY_SECONDS * 1000);

    const claimName = async (file: (typeof parsed.files)[number]): Promise<string | null> => {
      for (let n = 0; n <= MAX_COPY_NUMBER; n++) {
        const name = FileManagerKeys.numbered(file.name, n);
        const key = FileManagerKeys.build(folder.path, name);
        if (inFolder.has(key)) continue;
        const held = await claimPendingKey(
          {
            objectKey: key,
            fileName: name,
            contentType: contentTypeOf(file),
            sizeBytes: file.size,
            entityType: 'file_manager',
            metadata: { folder: folder.path || '/', uploadedVia: 'direct' },
          },
          staleBefore,
        );
        if (held) return name;
      }
      return null;
    };

    // One file at a time, so the files of one selection never race each other.
    const names: string[] = [];
    for (const file of parsed.files) {
      const name = await claimName(file);
      if (!name) {
        return NextResponse.json({ error: `יש כבר יותר מדי קבצים בשם ${file.name} בתיקייה` }, { status: 400 });
      }
      names.push(name);
    }

    const uploads = await Promise.all(
      parsed.files.map((file, i) =>
        issueTicket({
          key: FileManagerKeys.build(folder.path, names[i]),
          fileName: names[i],
          contentType: contentTypeOf(file),
          maxBytes: MAX_FILE_SIZE,
        }),
      ),
    );

    const res: PresignResponse = { uploads, maxBytes: MAX_FILE_SIZE };
    return NextResponse.json(res);
  } catch (error) {
    return errorResponse(error, 'שגיאה בהכנת ההעלאה');
  }
});
