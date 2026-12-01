import { NextResponse } from 'next/server';
import { contentTypeOf, parseUploadDescriptors, type PresignResponse } from '@/lib/directUpload/shared';
import { FileManagerKeys } from '@/lib/storage/keys';
import { statObject } from '@/lib/storage';
import { MAX_FILE_SIZE, MAX_FILE_SIZE_MB, issueTicket } from '@/lib/directUpload/server';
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
 * Body (JSON): { files: [{ name, type, size }], path: "folder/sub/" | "", reserved?: string[] }
 *
 * Keys are `{path}{name}`, the user's own file names. A name already in the
 * folder is never overwritten: the file gets the next free copy name, as a file
 * explorer numbers them ("image.jpg" → "image (1).jpg"). Phones name photos
 * alike, so this is the common case, not an edge. `reserved` lists the names
 * this same selection was already given by earlier calls (their bytes may not
 * have landed yet), so two files of one selection never get the same key. The
 * ticket's `fileName` is the name the file is saved under; ../confirm takes it.
 * No pending registry row is written here; ../confirm registers on success.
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

    const taken = new Set<string>(
      Array.isArray(body.reserved) ? body.reserved.filter((n): n is string => typeof n === 'string') : [],
    );
    const freeName = async (name: string): Promise<string | null> => {
      for (let n = 0; n <= MAX_COPY_NUMBER; n++) {
        const candidate = FileManagerKeys.numbered(name, n);
        if (taken.has(candidate)) continue;
        if (await statObject(FileManagerKeys.build(folder.path, candidate))) continue;
        return candidate;
      }
      return null;
    };

    // One file at a time: each name joins `taken` before the next is chosen.
    const names: string[] = [];
    for (const file of parsed.files) {
      const name = await freeName(file.name);
      if (!name) {
        return NextResponse.json({ error: `יש כבר יותר מדי קבצים בשם ${file.name} בתיקייה` }, { status: 400 });
      }
      taken.add(name);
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
