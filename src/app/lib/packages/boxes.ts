import { TransactionClient } from "@/lib/db";
import { resyncItemDims } from "@/app/lib/metrics/ledger/item-lifecycle";
import { parseItemQr, sameShipmentNumber } from "@/app/lib/itemQrParser";
import type { BoxSync } from "@/app/lib/shipments/contract";
import { PackageError } from "./errors";
import { MAX_PACKAGE_SEQ, baseOfId, itemIdFromBase, localDateParts, mintOrderKey, packageIdBase, packageIdFromBase } from "./ids";
import { addPackageItem, type CreatedPackage } from "./create-package";
import {
  type BoxDetails,
  type DetailCols,
  assertPackageRoute,
  boxDetails,
  deleteItemRows,
  enterRoute,
  forgetRouted,
  idCodeOrRefuse,
  insertItemRow,
  loadTemplate,
  releasePackageCounters,
  reservePackageCounters,
  resolveItemRoute,
} from "./lifecycle";
import { firstStep } from "./route-rules";
import { boxRouteNumber, unitsOfLine } from "./template-wire";
import { isOpeningRoute } from "./rules";
import { assertSerialsFree } from "./serials";
import { workDoneOn } from "./untouched";

/**
 * A box from the shipment to its opening (docs/features/packages/PLAN.md §6, as
 * changed on 2026-10-19 and 2026-10-27):
 *
 *   shipment saved  → syncShipmentBoxes: one PENDING box per declared unit of
 *                     each line — the package row with its id minted, linked
 *                     to its line (items.shipment_item_id) and carrying the
 *                     line's details (the certificate row), no route, nothing
 *                     inside. Its label prints from the shipment.
 *   intake scan     → intakeBox: the box enters its route and its items are
 *                     created from the package type's template, without
 *                     serials, with the box's details. undoIntake takes it
 *                     back while untouched.
 *   opening station → bindCertificateRow: the certificate row scanned at the
 *                     box makes sure the box is that row's (a label stuck on
 *                     the wrong box of the type is put right);
 *                     saveOpeningContents: the items that are really in the
 *                     box, each with its serial (details stay the
 *                     shipment's — the worker does not change them).
 *
 * "Pending" is exactly: a package row (item type is_package, package_id NULL)
 * with no item_routes row. Nothing reads the ledger for it: item_created is
 * recorded at intake, when the box gets its route.
 */

type BoxRow = DetailCols & {
  item_id: bigint;
  customer_id: number;
  shipment_id: number;
  item_type_id: number;
  item_type_desc: string;
  is_package: boolean;
  package_id: bigint | null;
  shipment_item_id: number | null;
  routed: boolean;
  is_sent: boolean | null;
};

const sameDetails = (a: BoxDetails, b: BoxDetails) =>
  a.makat === b.makat && a.model === b.model && a.manufacturer === b.manufacturer && a.manufacturerNo === b.manufacturerNo;
const byMintOrder = (a: { item_id: bigint }, b: { item_id: bigint }) => mintOrderKey(a.item_id).localeCompare(mintOrderKey(b.item_id));

/** The package row for an intake / undo, locked; refusals name the problem. */
async function lockBox(tx: TransactionClient, packageId: bigint): Promise<BoxRow> {
  const rows = await tx.$queryRaw<BoxRow[]>`
    SELECT i.item_id, i.customer_id, i.shipment_id, i.item_type_id, TRIM(t.item_type_desc) AS item_type_desc,
           t.is_package, i.package_id, i.shipment_item_id, (ir.item_id IS NOT NULL) AS routed, s.is_sent,
           i.makat, i.model, i.manufacturer_name, i.manufacturer_no
    FROM items i
    JOIN item_types t ON t.item_type_id = i.item_type_id
    LEFT JOIN item_routes ir ON ir.item_id = i.item_id
    LEFT JOIN shipments s ON s.id = i.shipment_id
    WHERE i.item_id = ${packageId}
    FOR UPDATE OF i
  `;
  const box = rows[0];
  if (!box) throw new PackageError("PACKAGE_NOT_FOUND", "לא נמצא מארז עם המזהה הזה", 404);
  if (!box.is_package || box.package_id != null) {
    throw new PackageError("NOT_A_PACKAGE", "זו מדבקה של פריט בתוך מארז — סרוק את מדבקת המארז", 409);
  }
  return box;
}

async function mintPendingBoxes(
  tx: TransactionClient,
  args: { customer: number; customerCode: string | null; shipment: number; packageType: number; lineId: number; details: BoxDetails; count: number },
): Promise<bigint[]> {
  if (args.count < 1) return [];
  const code = idCodeOrRefuse(args.customerCode);
  const day = localDateParts();
  const first = await reservePackageCounters(tx, code, day, args.count);
  const ids = Array.from({ length: args.count }, (_, k) => packageIdFromBase(packageIdBase(code, day.datePart, first + k)));
  const { makat, model, manufacturer, manufacturerNo } = args.details;
  await tx.$executeRaw`
    INSERT INTO items (item_id, customer_id, item_type_id, serial_no, makat, model, manufacturer_name,
                       manufacturer_no, shipment_id, shipment_item_id)
    SELECT v::bigint, ${args.customer}, ${args.packageType}, NULL, ${makat}, ${model}, ${manufacturer},
           ${manufacturerNo}, ${args.shipment}, ${args.lineId}
    FROM UNNEST(${ids.map(String)}::text[]) AS v
  `;
  return ids;
}

type SyncBox = DetailCols & {
  item_id: bigint;
  item_type_id: number;
  item_type_desc: string;
  shipment_item_id: number | null;
  customer_id: number;
  routed: boolean;
};

/**
 * Makes the shipment's boxes match its declared lines, line by line: a line
 * short of boxes gets pending ones, a line with too many loses its newest
 * pending ones, and every pending box carries its line's details as they are
 * now. A line edit touches only that line's boxes — the box labelled for row
 * 1 stays row 1's. Boxes already taken in are never touched: declaring fewer
 * than were taken in, or retyping their line, is refused. A pending box
 * minted for another customer is minted again (the id holds the customer).
 * A box no line claims (minted before boxes were linked) is adopted by a line
 * of its type with room, or removed if pending. A sent shipment is left alone.
 */
export async function syncShipmentBoxes(tx: TransactionClient, shipmentId: number): Promise<BoxSync> {
  // The shipment row lock serializes two saves of one shipment.
  const ship = (await tx.$queryRaw<{ customer_id: number; customer_code: string | null; makat: string | null; is_sent: boolean | null }[]>`
    SELECT s.customer_id, c.customer_code, s.makat, s.is_sent
    FROM shipments s
    LEFT JOIN customers c ON c.id = s.customer_id
    WHERE s.id = ${shipmentId}
    FOR UPDATE OF s
  `)[0];
  if (!ship || ship.is_sent) return { created: 0, removed: [], reminted: 0 };

  const lines = await tx.$queryRaw<(DetailCols & { id: number; item_type_id: number | null; quantity: number; item_type_desc: string | null })[]>`
    SELECT si.id, si.item_type_id, si.quantity, si.makat, si.model, si.manufacturer_name, si.manufacturer_no,
           TRIM(t.item_type_desc) AS item_type_desc
    FROM shipment_items si
    LEFT JOIN item_types t ON t.item_type_id = si.item_type_id
    WHERE si.shipment_id = ${shipmentId}
    ORDER BY si.id
  `;

  // Lock the boxes first, then read them in a statement of its own: an intake
  // that got there first has committed by now, and a fresh read sees its
  // route (a locking read would keep the join's older view).
  await tx.$queryRaw`SELECT item_id FROM items WHERE shipment_id = ${shipmentId} AND package_id IS NULL FOR UPDATE`;
  const boxes = await tx.$queryRaw<SyncBox[]>`
    SELECT i.item_id, i.item_type_id, TRIM(t.item_type_desc) AS item_type_desc, i.shipment_item_id, i.customer_id,
           (ir.item_id IS NOT NULL) AS routed, i.makat, i.model, i.manufacturer_name, i.manufacturer_no
    FROM items i
    JOIN item_types t ON t.item_type_id = i.item_type_id AND t.is_package
    LEFT JOIN item_routes ir ON ir.item_id = i.item_id
    WHERE i.shipment_id = ${shipmentId} AND i.package_id IS NULL
  `;

  let created = 0;
  let reminted = 0;
  const removed: bigint[] = [];
  const del = (ids: bigint[]) => deletePendingBoxes(tx, ids);

  const byLine = new Map<number, SyncBox[]>(lines.map((l) => [l.id, []]));
  const loose: SyncBox[] = [];
  for (const b of boxes) {
    const mine = b.shipment_item_id != null ? byLine.get(b.shipment_item_id) : undefined;
    if (mine) mine.push(b);
    else loose.push(b);
  }

  loose.sort((a, b) => Number(b.routed) - Number(a.routed) || byMintOrder(a, b));
  for (const b of loose) {
    const line = lines.find((l) => l.item_type_id === b.item_type_id && byLine.get(l.id)!.filter((x) => x.item_type_id === l.item_type_id).length < l.quantity);
    if (line) {
      await tx.$executeRaw`UPDATE items SET shipment_item_id = ${line.id} WHERE item_id = ${b.item_id}`;
      byLine.get(line.id)!.push(b);
    } else if (!b.routed) {
      await del([b.item_id]);
      removed.push(b.item_id);
    } else {
      const takenIn = boxes.filter((x) => x.item_type_id === b.item_type_id && x.routed).length;
      throw new PackageError(
        "SHIPMENT_BOXES_TAKEN_IN",
        `${b.item_type_desc}: ${takenIn === 1 ? "כבר נקלט מארז אחד" : `כבר נקלטו ${takenIn} מארזים`} — אי אפשר להצהיר על פחות`,
        409,
      );
    }
  }

  for (const [n, line] of lines.entries()) {
    const label = `שורה ${n + 1}${line.item_type_desc ? ` (${line.item_type_desc})` : ""}`;
    let mine = byLine.get(line.id)!;

    // The line was retyped: its pending boxes of the old type go; a box
    // already taken in keeps its type, so the line cannot change.
    const otherType = mine.filter((b) => b.item_type_id !== line.item_type_id);
    const takenOther = otherType.find((b) => b.routed);
    if (takenOther) {
      throw new PackageError("SHIPMENT_LINE_TAKEN_IN", `${label}: כבר נקלט ממנה ${takenOther.item_type_desc} — אי אפשר לשנות את סוג המארז בשורה`, 409);
    }
    await del(otherType.map((b) => b.item_id));
    removed.push(...otherType.map((b) => b.item_id));
    mine = mine.filter((b) => b.item_type_id === line.item_type_id);

    const takenIn = mine.filter((b) => b.routed).length;
    if (line.quantity < takenIn) {
      throw new PackageError(
        "SHIPMENT_BOXES_TAKEN_IN",
        `${label}: ${takenIn === 1 ? "כבר נקלט מארז אחד" : `כבר נקלטו ${takenIn} מארזים`} — אי אפשר להצהיר על פחות`,
        409,
      );
    }

    // The customer is part of the id: a pending box minted for another
    // customer is minted again below, under the shipment's customer.
    const stale = mine.filter((b) => !b.routed && b.customer_id !== ship.customer_id);
    await del(stale.map((b) => b.item_id));
    mine = mine.filter((b) => !stale.includes(b));
    const replaced = Math.min(stale.length, Math.max(0, line.quantity - mine.length));
    reminted += replaced;
    removed.push(...stale.slice(replaced).map((b) => b.item_id));

    if (mine.length > line.quantity) {
      const extra = mine.filter((b) => !b.routed).sort((a, b) => byMintOrder(b, a)).slice(0, mine.length - line.quantity);
      await del(extra.map((b) => b.item_id));
      removed.push(...extra.map((b) => b.item_id));
      mine = mine.filter((b) => !extra.includes(b));
    }

    // A line without a makat takes the shipment's.
    const details = boxDetails({ ...line, makat: line.makat?.trim() || ship.makat });
    if (mine.length < line.quantity && line.item_type_id != null) {
      const minted = await mintPendingBoxes(tx, {
        customer: ship.customer_id, customerCode: ship.customer_code, shipment: shipmentId, packageType: line.item_type_id, lineId: line.id, details,
        count: line.quantity - mine.length,
      });
      created += minted.length;
    }

    const outdated = mine.filter((b) => !b.routed && !sameDetails(boxDetails(b), details)).map((b) => String(b.item_id));
    if (outdated.length > 0) {
      await tx.$executeRaw`
        UPDATE items SET makat = ${details.makat}, model = ${details.model}, manufacturer_name = ${details.manufacturer},
                         manufacturer_no = ${details.manufacturerNo}
        WHERE item_id = ANY(${outdated}::text[]::bigint[])
      `;
    }
  }

  return { created, removed: removed.map(String), reminted };
}

/** Pending boxes go: an items row each and nothing else — no route row, so
 *  nothing in the ledger (item_created is recorded at intake). */
export async function deletePendingBoxes(tx: TransactionClient, ids: bigint[]): Promise<void> {
  if (ids.length > 0) await tx.items.deleteMany({ where: { item_id: { in: ids } } });
}

/**
 * Removes a shipment's boxes. Refuses while any box was taken in, unless
 * `withTakenIn` (a manager's delete, ACCESS.deleteTakenInShipment): then the
 * boxes taken in go too, with the items inside them and everything they own
 * (lifecycle.ts forgetRouted — results, reports, route history, the ledger).
 * The boxes never taken in give their numbers back (releasePackageCounters).
 */
export async function dropShipmentBoxes(tx: TransactionClient, shipmentId: number, opts: { withTakenIn?: boolean } = {}): Promise<void> {
  // The items inside a box are its shipment's too; the package_id arm keeps one that says otherwise.
  await tx.$queryRaw`
    SELECT item_id FROM items
    WHERE shipment_id = ${shipmentId} OR package_id IN (SELECT item_id FROM items WHERE shipment_id = ${shipmentId})
    FOR UPDATE
  `;
  const rows = await tx.$queryRaw<{ item_id: bigint; routed: boolean; in_box: boolean }[]>`
    SELECT i.item_id, (ir.item_id IS NOT NULL) AS routed, (i.package_id IS NOT NULL) AS in_box
    FROM items i LEFT JOIN item_routes ir ON ir.item_id = i.item_id
    WHERE i.shipment_id = ${shipmentId} OR i.package_id IN (SELECT item_id FROM items WHERE shipment_id = ${shipmentId})
  `;
  const routed = rows.filter((r) => r.routed).map((r) => r.item_id);
  if (routed.length > 0) {
    if (!opts.withTakenIn) throw new PackageError("SHIPMENT_TAKEN_IN", "לא ניתן למחוק משלוח שמארזים ממנו כבר נקלטו", 409);
    await forgetRouted(tx, routed);
  }
  // The items inside a box first: they hold the FK (package_id) to it.
  for (const inBox of [true, false]) {
    const ids = rows.filter((r) => r.in_box === inBox).map((r) => r.item_id);
    if (ids.length > 0) await tx.items.deleteMany({ where: { item_id: { in: ids } } });
  }
  await releasePackageCounters(tx, rows.filter((r) => !r.routed && !r.in_box).map((r) => r.item_id));
}

/** A shipment that went out takes no more intakes: its boxes still waiting
 *  for one go (they hold nothing and no ledger rows). */
export async function dropPendingBoxesOfSentShipment(tx: TransactionClient, shipmentId: number): Promise<void> {
  await tx.$executeRaw`
    DELETE FROM items i
    USING item_types t
    WHERE t.item_type_id = i.item_type_id AND t.is_package
      AND i.shipment_id = ${shipmentId} AND i.package_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM item_routes ir WHERE ir.item_id = i.item_id)
      AND NOT EXISTS (SELECT 1 FROM items m WHERE m.package_id = i.item_id)
  `;
}

/** Was any box of the shipment taken in? */
export async function anyBoxTakenIn(tx: TransactionClient, shipmentId: number): Promise<boolean> {
  const rows = await tx.$queryRaw<{ n: number }[]>`
    SELECT COUNT(*)::int AS n FROM items i JOIN item_routes ir ON ir.item_id = i.item_id WHERE i.shipment_id = ${shipmentId}
  `;
  return (rows[0]?.n ?? 0) > 0;
}

/** The boxes of shipment lines being removed: refused while one was taken in,
 *  otherwise deleted. Answers their ids. */
export async function dropLineBoxes(tx: TransactionClient, lineIds: number[]): Promise<string[]> {
  // Lock, then read fresh: an intake of one of these boxes that got there
  // first is seen as taken in.
  await tx.$queryRaw`SELECT item_id FROM items WHERE shipment_item_id = ANY(${lineIds}::int[]) FOR UPDATE`;
  const boxes = await tx.$queryRaw<{ item_id: bigint; routed: boolean; item_type_desc: string }[]>`
    SELECT i.item_id, (ir.item_id IS NOT NULL) AS routed, TRIM(t.item_type_desc) AS item_type_desc
    FROM items i
    JOIN item_types t ON t.item_type_id = i.item_type_id
    LEFT JOIN item_routes ir ON ir.item_id = i.item_id
    WHERE i.shipment_item_id = ANY(${lineIds}::int[]) AND i.package_id IS NULL
  `;
  const taken = boxes.find((b) => b.routed);
  if (taken) {
    throw new PackageError("SHIPMENT_LINE_TAKEN_IN", `אי אפשר להסיר את השורה של ${taken.item_type_desc}: כבר נקלטו ממנה מארזים`, 409);
  }
  await deletePendingBoxes(tx, boxes.map((b) => b.item_id));
  return boxes.map((b) => String(b.item_id));
}

/**
 * The intake scan: a pending box enters its route (the package type's
 * default route) and its items are created from the template, one per unit,
 * in the template's order — without serials, which the opening station
 * records. Each item takes the box's details (its shipment line's
 * certificate row); the template names types, quantities and routes only.
 * Same routing rules as createPackage.
 */
export async function intakeBox(tx: TransactionClient, packageId: bigint): Promise<CreatedPackage> {
  const box = await lockBox(tx, packageId);
  if (box.routed) throw new PackageError("ALREADY_TAKEN_IN", "המארז הזה כבר נקלט", 409);
  if (box.is_sent) throw new PackageError("SHIPMENT_SENT", "המשלוח של המארז הזה כבר נשלח", 409);

  const template = await loadTemplate(tx, box.item_type_id);
  const units = template.flatMap((l) => Array.from({ length: unitsOfLine(l.quantity) }, () => l));
  if (units.length === 0) {
    throw new PackageError("NO_TEMPLATE", `ל${box.item_type_desc} לא הוגדרה תכולה — יש להגדיר אותה בהגדרות סוגי המארזים`, 409);
  }
  if (units.length > MAX_PACKAGE_SEQ) {
    throw new PackageError("TOO_MANY_ITEMS", `מארז יכול להכיל עד ${MAX_PACKAGE_SEQ} פריטים`);
  }

  const typeRow = await tx.item_types.findUnique({ where: { item_type_id: box.item_type_id }, select: { default_route_number: true } });
  const routeNumber = boxRouteNumber(null, typeRow?.default_route_number);
  const pkgRoute = await assertPackageRoute(tx, box.item_type_id, routeNumber);

  const descs = new Map(
    (await tx.item_types.findMany({
      where: { item_type_id: { in: [...new Set(units.map((u) => u.item_type_id))] } },
      select: { item_type_id: true, item_type_desc: true },
    })).map((t) => [t.item_type_id, t.item_type_desc.trim()]),
  );
  const routes: number[] = [];
  for (const u of units) {
    routes.push(await resolveItemRoute(tx, { itemType: u.item_type_id }, template, pkgRoute, descs.get(u.item_type_id) ?? ""));
  }

  await tx.$executeRaw`
    UPDATE items SET template_snapshot = ${JSON.stringify(template)}::jsonb, package_next_seq = ${units.length + 1}::smallint
    WHERE item_id = ${packageId}
  `;
  const firstStepTypeId = firstStep(pkgRoute.shape);
  await enterRoute(tx, { itemId: packageId, itemType: box.item_type_id, routeNumber, firstStepTypeId });

  const base = baseOfId(packageId);
  const fromBox = boxDetails(box);
  const itemIds: number[] = [];
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    const itemId = itemIdFromBase(base, i + 1);
    await insertItemRow(tx, {
      itemId,
      customer: box.customer_id,
      shipment: box.shipment_id,
      itemType: u.item_type_id,
      serialNumber: null,
      ...fromBox,
      packageId,
      packageSeq: i + 1,
      templateSnapshot: null,
    });
    await enterRoute(tx, { itemId, itemType: u.item_type_id, routeNumber: routes[i], firstStepTypeId });
    itemIds.push(Number(itemId));
  }
  return { packageId: Number(packageId), itemIds };
}

/** Takes an intake back while nobody has worked on the box: its items go and
 *  it is pending again, its label still good. */
export async function undoIntake(tx: TransactionClient, packageId: bigint): Promise<void> {
  const box = await lockBox(tx, packageId);
  if (!box.routed) throw new PackageError("NOT_TAKEN_IN", "המארז הזה עוד לא נקלט", 409);
  const members = await tx.items.findMany({ where: { package_id: packageId }, select: { item_id: true } });
  const ids = [packageId, ...members.map((m) => m.item_id)];
  const why = await workDoneOn(tx, ids);
  if (why) throw new PackageError("PACKAGE_TOUCHED", `${why} — אי אפשר לבטל את הקליטה`, 409);
  await forgetRouted(tx, ids);
  await tx.items.deleteMany({ where: { package_id: packageId } });
  await tx.$executeRaw`UPDATE items SET template_snapshot = NULL, package_next_seq = 1 WHERE item_id = ${packageId}`;
}

/** Only the opening station changes what is in a box (rules.ts isOpeningRoute). */
async function assertAtOpening(tx: TransactionClient, packageId: bigint): Promise<void> {
  const route = await tx.item_routes.findUnique({
    where: { item_id: packageId },
    select: { current_route_step: true, current_status: true, is_finished: true },
  });
  if (!route) throw new PackageError("NOT_TAKEN_IN", "המארז עוד לא נקלט", 409);
  if (!isOpeningRoute(route)) throw new PackageError("PACKAGE_NOT_OPENING", "את תכולת המארז מעדכנים רק בעמדת הפתיחה", 409);
}

async function setBoxLine(tx: TransactionClient, boxId: bigint, lineId: number | null, d: BoxDetails): Promise<void> {
  await tx.$executeRaw`
    UPDATE items SET shipment_item_id = ${lineId}, makat = ${d.makat}, model = ${d.model},
                     manufacturer_name = ${d.manufacturer}, manufacturer_no = ${d.manufacturerNo}
    WHERE item_id = ${boxId}
  `;
  await tx.$executeRaw`
    UPDATE items SET makat = ${d.makat}, model = ${d.model}, manufacturer_name = ${d.manufacturer}, manufacturer_no = ${d.manufacturerNo}
    WHERE package_id = ${boxId}
  `;
}

/** What scanning a certificate row at the opening station found. */
export type CertRowBinding = {
  /** The row is one of the shipment's lines (scanned when the shipment was saved). */
  matched: boolean;
  /** The box was another row's until now: its label was on this row's box. */
  moved: boolean;
  /** The row's number on the certificate (מס"ד). */
  rowNo: string;
  /** The row's serial — a row with one is a single unit, this box. */
  serialNumber: string | null;
  /** The box's details as they are now (null when the row matched no line). */
  details: BoxDetails | null;
};

/**
 * The certificate row scanned at the opening station, at the box it
 * describes. A row of another shipment, or of another package type, is
 * refused. A row the shipment never scanned changes nothing (its serial still
 * fills the field). Otherwise the box becomes that row's: when its label was
 * on another row's box, it takes the scanned row's line and details (its
 * items too), and a box of the scanned row that nobody has opened takes this
 * box's old line in turn — every row keeps its count of boxes. When every box
 * of the row was opened already, the scan is refused: the row is someone
 * else's, or was scanned at the wrong box.
 */
export async function bindCertificateRow(tx: TransactionClient, packageId: bigint, barcode: string): Promise<CertRowBinding> {
  const row = parseItemQr(barcode.trim())?.[0];
  if (!row) throw new PackageError("NOT_A_CERT_ROW", "ברקוד השורה לא נקרא במלואו — סרוק שוב", 400);
  const box = await lockBox(tx, packageId);
  await assertAtOpening(tx, packageId);

  const ship = await tx.shipments.findUnique({ where: { id: box.shipment_id }, select: { shipment_code: true, makat: true } });
  if (row.shipmentNumber && !sameShipmentNumber(row.shipmentNumber, ship?.shipment_code)) {
    throw new PackageError("CERT_ROW_OTHER_SHIPMENT", `השורה שייכת לתעודת משלוח ${row.shipmentNumber}, והמארז ממשלוח ${ship?.shipment_code?.trim() ?? ""}`, 409);
  }
  const base = { rowNo: row.rowNum, serialNumber: row.serialNumber };
  const lines = await tx.$queryRaw<(DetailCols & { id: number; item_type_id: number | null; item_type_desc: string | null; cert_row_raw: string | null })[]>`
    SELECT si.id, si.item_type_id, TRIM(t.item_type_desc) AS item_type_desc, si.cert_row_raw,
           si.makat, si.model, si.manufacturer_name, si.manufacturer_no
    FROM shipment_items si LEFT JOIN item_types t ON t.item_type_id = si.item_type_id
    WHERE si.shipment_id = ${box.shipment_id}
  `;
  const line = lines.find((l) => l.cert_row_raw === row.raw);
  if (!line) return { ...base, matched: false, moved: false, details: null };
  if (line.item_type_id !== box.item_type_id) {
    throw new PackageError("CERT_ROW_OTHER_TYPE", `שורה ${row.rowNum} בתעודה היא של ${line.item_type_desc ?? "סוג מארז אחר"}, והמארז הוא ${box.item_type_desc}`, 409);
  }
  const detailsOf = (l: DetailCols) => boxDetails({ ...l, makat: l.makat?.trim() || ship?.makat || "" });
  if (box.shipment_item_id === line.id) return { ...base, matched: true, moved: false, details: boxDetails(box) };

  const partners = await tx.$queryRaw<{ item_id: bigint; routed: boolean; opened: boolean }[]>`
    SELECT i.item_id, (ir.item_id IS NOT NULL) AS routed,
           EXISTS (SELECT 1 FROM items m WHERE m.package_id = i.item_id AND m.serial_no IS NOT NULL) AS opened
    FROM items i LEFT JOIN item_routes ir ON ir.item_id = i.item_id
    WHERE i.shipment_item_id = ${line.id} AND i.item_id <> ${packageId} AND i.package_id IS NULL
  `;
  const partner = partners.find((p) => !p.routed) ?? partners.find((p) => !p.opened);
  if (!partner && partners.length > 0) {
    throw new PackageError("CERT_ROW_TAKEN", `כל המארזים של שורה ${row.rowNum} בתעודה כבר נפתחו — בדוק שסרקת את השורה של המארז הזה`, 409);
  }

  const details = detailsOf(line);
  await setBoxLine(tx, packageId, line.id, details);
  if (partner) {
    const old = lines.find((l) => l.id === box.shipment_item_id);
    await setBoxLine(tx, partner.item_id, old?.id ?? null, old ? detailsOf(old) : boxDetails(box));
  }
  return { ...base, matched: true, moved: true, details };
}

export type OpeningItem = { itemId: string; serialNumber: string };
export type OpeningAdd = { itemType: number; serialNumber: string };

/**
 * The opening station records what is really in the box: every item kept
 * gets its serial, items that did not come are removed, items the template
 * did not foresee are added. The serial is the only thing the worker gives:
 * details are the shipment's — a kept item keeps its own (an item taken in
 * before items inherited them, with none, gets the box's), an added item
 * takes the box's. Serials follow the intake rule
 * (lib/packages/serials.ts): not twice in the box, not on another item of
 * the same type in this shipment. Refusals carry `itemIndex` into the list
 * `items` then `add`, as the wizard shows them.
 */
export async function saveOpeningContents(
  tx: TransactionClient,
  packageId: bigint,
  input: { items: OpeningItem[]; remove: string[]; add: OpeningAdd[] },
): Promise<void> {
  const box = await tx.items.findUnique({
    where: { item_id: packageId },
    select: { shipment_id: true, package_id: true, makat: true, model: true, manufacturer_name: true, manufacturer_no: true },
  });
  if (!box || box.package_id != null) throw new PackageError("PACKAGE_NOT_FOUND", "המארז לא נמצא", 404);
  await assertAtOpening(tx, packageId);

  const members = await tx.items.findMany({
    where: { package_id: packageId },
    select: { item_id: true, item_type_id: true, makat: true, model: true, manufacturer_name: true, manufacturer_no: true },
  });
  const memberType = new Map(members.map((m) => [m.item_id.toString(), m.item_type_id]));
  const memberById = new Map(members.map((m) => [m.item_id.toString(), m]));
  const fromBox = boxDetails(box);
  const removeIds = [...new Set(input.remove)];
  for (const id of removeIds) if (!memberType.has(id)) throw new PackageError("NOT_IN_PACKAGE", "פריט שאינו במארז", 400);
  for (const it of input.items) {
    if (!memberType.has(it.itemId) || removeIds.includes(it.itemId)) throw new PackageError("NOT_IN_PACKAGE", "פריט שאינו במארז", 400);
  }
  if (members.length - removeIds.length + input.add.length < 1) {
    throw new PackageError("EMPTY_PACKAGE", "מארז חייב להכיל לפחות פריט אחד");
  }

  await assertSerialsFree(tx, box.shipment_id, [
    ...input.items.map((it) => ({ itemType: memberType.get(it.itemId)!, serialNumber: it.serialNumber })),
    ...input.add,
  ], { requireSerial: true, inPackage: packageId });

  // Items that did not come: still at the opening with the box, nothing
  // recorded on them (the station started them along with the box).
  for (const id of removeIds) {
    const itemId = BigInt(id);
    const why = await workDoneOn(tx, [itemId], { atOpening: true, noun: "פריט" });
    if (why) throw new PackageError("ITEM_TOUCHED", `${why} — אי אפשר לסמן אותו כ״לא הגיע״`, 409);
    await deleteItemRows(tx, itemId);
  }
  for (const it of input.items) {
    const itemId = BigInt(it.itemId);
    const blank = !Object.values(boxDetails(memberById.get(it.itemId)!)).some(Boolean);
    await tx.items.update({
      where: { item_id: itemId },
      data: {
        serial_no: it.serialNumber.trim(),
        ...(blank && {
          makat: fromBox.makat,
          model: fromBox.model,
          manufacturer_name: fromBox.manufacturer,
          manufacturer_no: fromBox.manufacturerNo,
        }),
      },
    });
    await resyncItemDims(tx, itemId);
  }
  for (let k = 0; k < input.add.length; k++) {
    try {
      await addPackageItem(tx, packageId, { ...input.add[k], ...fromBox, routeNumber: null });
    } catch (e) {
      // On the added row it is about (after the kept ones, as the list runs).
      if (e instanceof PackageError && e.itemIndex == null) throw new PackageError(e.code, e.message, e.status, input.items.length + k);
      throw e;
    }
  }
}
