import { prisma } from "@/lib/db";
import { HttpError } from "@/lib/http/errors";
import { intakeBox } from "./boxes";
import { idOfLabel } from "./ids";

/** The most boxes one request takes in; the board sends a longer list in parts. */
export const MAX_BULK_INTAKE = 100;

export type BulkIntakeResult = {
  /** In the order asked: each box taken in, with how many items it now holds. */
  taken: { id: string; items: number }[];
  /** Each box refused, with the reason shown to the worker as-is. */
  failed: { id: string; error: string; code?: string }[];
};

const FAILED_TEXT = "קליטת המארז נכשלה";

/**
 * Takes in several pending boxes at once (the packages board's "קלוט הכל" /
 * "קלוט נבחרים"): the same intake as a scanned label (boxes.ts intakeBox),
 * each box in a transaction of its own, so one box's refusal (a sent
 * shipment, a label of an item inside a box, a box already taken in) is
 * reported for that box and the others still go in. A label named twice is
 * taken in once.
 */
export async function intakeBoxes(labels: string[]): Promise<BulkIntakeResult> {
  const out: BulkIntakeResult = { taken: [], failed: [] };
  for (const label of new Set(labels.map((l) => l.trim()))) {
    const id = idOfLabel(label);
    if (id == null) {
      out.failed.push({ id: label, error: "זה אינו מזהה של מארז", code: "NOT_A_LABEL" });
      continue;
    }
    try {
      const created = await prisma.$transaction((tx) => intakeBox(tx, id));
      out.taken.push({ id: String(id), items: created.itemIds.length });
    } catch (error) {
      if (error instanceof HttpError) {
        out.failed.push({ id: String(id), error: error.message, ...(error.code ? { code: error.code } : {}) });
      } else {
        console.error(FAILED_TEXT, id, error);
        out.failed.push({ id: String(id), error: FAILED_TEXT });
      }
    }
  }
  return out;
}
