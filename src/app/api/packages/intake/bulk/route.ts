import { NextResponse, type NextRequest } from "next/server";
import { withAuth } from "@/lib/auth/withAuth";
import { ACCESS } from "@/lib/auth/roles";
import { ledgerWrite } from "@/app/lib/metrics/ledger/schema-gate";
import { MAX_BULK_INTAKE, intakeBoxes } from "@/app/lib/packages/bulk-intake";

export const runtime = "nodejs";

/**
 * POST /api/packages/intake/bulk { ids: string[] } — several pending boxes
 * taken in at once from the packages board, each as if its label had been
 * scanned (lib/packages/bulk-intake.ts). One box's refusal does not stop the
 * others: answers 200 { taken: [{ id, items }], failed: [{ id, error, code }] }.
 * At most MAX_BULK_INTAKE ids per request. ACCESS.intake only.
 */
export const POST = withAuth((req: NextRequest) => ledgerWrite("הקליטה המרוכזת נכשלה", async () => {
  const body = await req.json().catch(() => null);
  const ids: unknown = body?.ids;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === "string")) {
    return NextResponse.json({ error: "לא נבחרו מארזים לקליטה" }, { status: 400 });
  }
  if (ids.length > MAX_BULK_INTAKE) {
    return NextResponse.json({ error: `אפשר לקלוט עד ${MAX_BULK_INTAKE} מארזים בבקשה אחת` }, { status: 400 });
  }
  return NextResponse.json(await intakeBoxes(ids as string[]));
}), { perm: ACCESS.intake });
