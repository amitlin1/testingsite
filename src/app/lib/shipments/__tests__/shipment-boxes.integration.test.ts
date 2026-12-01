// A shipment's boxes follow its lines (docs/features/packages/PLAN.md §6, 2026-10-27):
// every box keeps the line — the certificate row — it was minted for, an edit
// touches only the lines it changes, and the opening station's row scan puts
// a box whose label was stuck on another row's box back on its row. Against a
// real database.
//
// Runs ONLY with TEST_DATABASE_URL (a throwaway database carrying every
// migration); borrows the write-path harness and its fixture.
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Prisma } from "@prisma/client";
import * as H from "@/test-support/db-harness";
import { errorCode } from "@/lib/errors";
import { localDateParts } from "@/app/lib/packages/ids";

const BOX_TYPE = H.ITEM_TYPE_PACKAGE_CLOSE; // route [INTAKE, CLOSE]
const OTHER_CUSTOMER = 8;

type Boxes = typeof import("../../packages/boxes");
type Lines = typeof import("../lines");
type Save = typeof import("../save");
let boxes: Boxes;
let lines: Lines;
let saveMod: Save;

const ROW1 = "1|M-1|SONY|V1|111||1|1|PO-1|SHIP-1";
const ROW2 = "2|M-2|SONY|V2|222||1|1|PO-2|SHIP-1";

const tx = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => H.h().prisma.$transaction(fn);
const sync = () => tx((t) => boxes.syncShipmentBoxes(t, H.SHIPMENT_ID));

/** Saves the shipment's lines as the edit form sends them (PUT /api/shipments/[id]: save.ts updateShipment). */
async function save(sent: Record<string, unknown>[]) {
  const ship = await H.h().prisma.shipments.findUniqueOrThrow({
    where: { id: H.SHIPMENT_ID },
    select: { shipment_code: true, customer_id: true, shipment_date: true, recieving_worker_id: true, recieving_worker_name: true },
  });
  const r = await saveMod.updateShipment(H.SHIPMENT_ID, ship, {
    shipment_code: ship.shipment_code,
    customer_id: ship.customer_id,
    shipment_date: ship.shipment_date ?? new Date(),
    lines: lines.readShipmentLines(sent, "SHIP-1"),
    makat: null,
    receiver: { id: ship.recieving_worker_id, name: ship.recieving_worker_name },
    sender: { id: null, name: null },
    sourceId: null,
    allowDuplicate: false,
    byLineId: true,
  }, { dryRun: false });
  return r.boxes;
}

const line = (row: string, extra: Record<string, unknown> = {}) => ({
  item_type_id: BOX_TYPE, quantity: 1, makat: row.split("|")[4], model: row.split("|")[3], manufacturer_name: "SONY",
  cert_row_no: row.split("|")[0], cert_row_raw: row, ...extra,
});

const boxRows = () =>
  H.q<{ item_id: string; shipment_item_id: number | null; makat: string; customer_id: number; routed: boolean }>(
    `SELECT i.item_id::text, i.shipment_item_id, i.makat, i.customer_id, (ir.item_id IS NOT NULL) AS routed
     FROM items i LEFT JOIN item_routes ir ON ir.item_id = i.item_id
     WHERE i.shipment_id = $1 AND i.package_id IS NULL ORDER BY i.item_id`, [H.SHIPMENT_ID]);
/** The day's counter in each of a shipment's box ids (CCC ddMMyy NNNN 00), in order. */
const numbersOf = async (shipmentId: number) =>
  (await H.q<{ item_id: string }>(
    "SELECT item_id::text FROM items WHERE shipment_id = $1 AND package_id IS NULL ORDER BY item_id", [shipmentId],
  )).map((r) => Number(r.item_id.slice(-6, -2)));
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => from + k);

/** A new shipment of `quantity` boxes as the intake form saves it (POST /api/shipments: save.ts createShipment). */
async function enter(code: string, customer: number, quantity: number) {
  const s = await saveMod.createShipment({
    shipment_code: code, customer_id: customer, shipment_date: new Date(),
    lines: lines.readShipmentLines([line(ROW1, { quantity, cert_row_raw: null })], code),
    amount: quantity, makat: "MK-1", receiver: { id: null, name: null }, sender: { id: null, name: null },
    sourceId: null, poc: null, allowDuplicate: true,
  });
  return { id: s.id, numbers: await numbersOf(s.id) };
}
const drop = (shipmentId: number, withTakenIn = false) => tx((t) => saveMod.deleteShipment(t, shipmentId, { withTakenIn }));

const lineIds = async () => (await H.q<{ id: number }>("SELECT id FROM shipment_items WHERE shipment_id = $1 ORDER BY id", [H.SHIPMENT_ID])).map((r) => r.id);

describe("shipment boxes follow their lines", { skip: H.skipReason() }, () => {
  before(async () => {
    await H.setup();
    boxes = await import("../../packages/boxes");
    lines = await import("../lines");
    saveMod = await import("../save");
  });
  after(async () => {
    await H.teardown();
  });

  beforeEach(async () => {
    await H.resetDb();
    await H.q("INSERT INTO customers (id, name, customer_code) VALUES ($1, 'OTHER', '902')", [OTHER_CUSTOMER]);
    // The fixture's shipment carries a fixed id: shipments created here (enter) take the next ones.
    await H.q("SELECT setval(pg_get_serial_sequence('shipments', 'id'), (SELECT MAX(id) FROM shipments))");
    await H.q(
      `INSERT INTO package_contents (package_type_id, item_type_id, quantity, route_number, sort_order) VALUES ($1, $2, 1, 1, 0)`,
      [BOX_TYPE, H.ITEM_TYPE_IN_BOX],
    );
  });

  it("1. each box keeps its own line; removing row 1 removes row 1's box, not the newest", async () => {
    await save([line(ROW1), line(ROW2)]);
    const [l1, l2] = await lineIds();
    let bs = await boxRows();
    assert.equal(bs.length, 2);
    const box1 = bs.find((b) => b.shipment_item_id === l1)!;
    const box2 = bs.find((b) => b.shipment_item_id === l2)!;
    assert.equal(box1.makat, "111");
    assert.equal(box2.makat, "222");

    const r = await save([line(ROW2, { line_id: l2 })]);
    assert.deepEqual(r.removed, [box1.item_id], "the removed box is row 1's");
    bs = await boxRows();
    assert.equal(bs.length, 1);
    assert.equal(bs[0].item_id, box2.item_id, "row 2's box keeps its id — its label still scans");
    assert.equal(bs[0].makat, "222", "and keeps row 2's details");
  });

  it("2. a line edited in place keeps its boxes; fewer boxes removes the newest of that line", async () => {
    await save([line(ROW1, { quantity: 3 })]);
    const [l1] = await lineIds();
    const before = (await boxRows()).map((b) => b.item_id);
    const r = await save([line(ROW1, { line_id: l1, quantity: 2, makat: "111-FIXED" })]);
    assert.deepEqual(r.removed, [before[2]], "the newest box goes");
    const bs = await boxRows();
    assert.deepEqual(bs.map((b) => b.item_id), before.slice(0, 2));
    assert.ok(bs.every((b) => b.makat === "111-FIXED" && b.shipment_item_id === l1), "pending boxes take the edited details");
  });

  it("3. all boxes of a line minted together: consecutive counters, one reservation", async () => {
    const r = await save([line(ROW1, { quantity: 300 })]);
    assert.equal(r.created, 300);
    const bs = await boxRows();
    assert.equal(bs.length, 300);
    const counters = bs.map((b) => Number(b.item_id.slice(-6, -2))).sort((a, b) => a - b);
    assert.deepEqual(counters, Array.from({ length: 300 }, (_, k) => counters[0] + k));
    const [day] = await H.q<{ counter: number }>("SELECT counter FROM customer_daily_counters WHERE customer_code = '901'");
    assert.equal(day.counter, counters[299]);
  });

  it("4. taken-in boxes: their line cannot go or change type, and fewer than were taken in is refused", async () => {
    await save([line(ROW1, { quantity: 3 })]);
    const [l1] = await lineIds();
    const [b1, b2, b3] = await boxRows();
    await tx((t) => boxes.intakeBox(t, BigInt(b1.item_id)));
    await tx((t) => boxes.intakeBox(t, BigInt(b2.item_id)));

    await assert.rejects(save([line(ROW2)]), (e) => errorCode(e) === "SHIPMENT_LINE_TAKEN_IN");
    await assert.rejects(save([line(ROW1, { line_id: l1, item_type_id: H.ITEM_TYPE_PACKAGE })]), (e) => errorCode(e) === "SHIPMENT_LINE_TAKEN_IN");
    await assert.rejects(save([line(ROW1, { line_id: l1, quantity: 1 })]), (e) => errorCode(e) === "SHIPMENT_BOXES_TAKEN_IN");
    const kept = await save([line(ROW1, { line_id: l1, quantity: 2 })]);
    assert.deepEqual(kept.removed, [b3.item_id], "only the pending box goes");
    assert.deepEqual((await boxRows()).map((b) => b.item_id), [b1.item_id, b2.item_id]);
  });

  it("5. a new customer re-mints the pending boxes under it", async () => {
    await save([line(ROW1, { quantity: 2 })]);
    const [l1] = await lineIds();
    const old = (await boxRows()).map((b) => b.item_id);
    await H.q("UPDATE shipments SET customer_id = $1 WHERE id = $2", [OTHER_CUSTOMER, H.SHIPMENT_ID]);
    const r = await save([line(ROW1, { line_id: l1, quantity: 2 })]);
    assert.equal(r.reminted, 2);
    assert.deepEqual(r.removed, []);
    const bs = await boxRows();
    assert.equal(bs.length, 2);
    assert.ok(bs.every((b) => b.customer_id === OTHER_CUSTOMER && b.item_id.slice(0, 3) === "902" && !old.includes(b.item_id)));
  });

  it("6. a box no line claims (minted before boxes were linked) is adopted, or removed when nothing has room", async () => {
    await save([line(ROW1, { quantity: 1 })]);
    await H.q("UPDATE items SET shipment_item_id = NULL WHERE shipment_id = $1", [H.SHIPMENT_ID]);
    const [l1] = await lineIds();
    await sync();
    assert.deepEqual((await boxRows()).map((b) => b.shipment_item_id), [l1]);
    await H.q("UPDATE items SET shipment_item_id = NULL WHERE shipment_id = $1", [H.SHIPMENT_ID]);
    await H.q("UPDATE shipment_items SET quantity = 1, item_type_id = $1 WHERE id = $2", [H.ITEM_TYPE_PACKAGE, l1]);
    const r = await sync();
    assert.equal(r.removed.length, 1, "a pending box of a type no line declares goes");
    assert.equal(r.created, 1, "and the line gets a box of its own type");
  });

  it("7. the opening's row scan: a label on the wrong row's box is put right, with a partner swap", async () => {
    await save([line(ROW1), line(ROW2)]);
    const [l1, l2] = await lineIds();
    const bs = await boxRows();
    const a = bs.find((b) => b.shipment_item_id === l1)!;
    const b = bs.find((b) => b.shipment_item_id === l2)!;
    await tx((t) => boxes.intakeBox(t, BigInt(a.item_id)));
    await tx((t) => boxes.intakeBox(t, BigInt(b.item_id)));

    // Box A is physically row 2's: its row is scanned at it.
    const res = await tx((t) => boxes.bindCertificateRow(t, BigInt(a.item_id), `2^${ROW2}`));
    assert.equal(res.matched, true);
    assert.equal(res.moved, true);
    assert.equal(res.details?.makat, "222");
    const after = await boxRows();
    assert.equal(after.find((x) => x.item_id === a.item_id)!.shipment_item_id, l2);
    assert.equal(after.find((x) => x.item_id === b.item_id)!.shipment_item_id, l1, "B, not opened yet, takes A's old row");
    const items = await H.q<{ package_id: string; makat: string }>("SELECT package_id::text, makat FROM items WHERE package_id IN ($1, $2)", [a.item_id, b.item_id]);
    assert.ok(items.filter((i) => i.package_id === a.item_id).every((i) => i.makat === "222"), "A's items take row 2's details");
    assert.ok(items.filter((i) => i.package_id === b.item_id).every((i) => i.makat === "111"), "B's items take row 1's");

    // The same scan again changes nothing.
    const again = await tx((t) => boxes.bindCertificateRow(t, BigInt(a.item_id), `2^${ROW2}`));
    assert.equal(again.moved, false);

    // A row of another certificate is refused; a row the shipment never scanned only fills the serial.
    await assert.rejects(
      tx((t) => boxes.bindCertificateRow(t, BigInt(a.item_id), "2^1|M-1|SONY|V1|111|SN-9|1|1|PO-1|SHIP-OTHER")),
      (e) => errorCode(e) === "CERT_ROW_OTHER_SHIPMENT",
    );
    const unknown = await tx((t) => boxes.bindCertificateRow(t, BigInt(a.item_id), "2^9|M-9|LG|V9|999|SN-9|1|1|PO-9"));
    assert.equal(unknown.matched, false);
    assert.equal(unknown.serialNumber, "SN-9");
  });

  it("8. the duplicate certificate: the same number, case-blind, and the same customer", async () => {
    const found = await tx((t) => lines.findDuplicateShipment(t, " ship-1 ", H.CUSTOMER_ID));
    assert.equal(found?.id, H.SHIPMENT_ID);
    assert.equal(await tx((t) => lines.findDuplicateShipment(t, "SHIP-1", H.CUSTOMER_ID, H.SHIPMENT_ID)), null, "a shipment is not its own duplicate");
    assert.equal(await tx((t) => lines.findDuplicateShipment(t, "SHIP-1", OTHER_CUSTOMER)), null, "another customer's certificate is another shipment");
  });

  it("9. a shipment with boxes taken in: refused, unless deleted with them — boxes, their items and their routes", async () => {
    await save([line(ROW1, { quantity: 2 })]);
    const [b1] = await boxRows();
    await tx((t) => boxes.intakeBox(t, BigInt(b1.item_id)));
    const owned = () => H.q<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM items i WHERE i.shipment_id = $1 OR i.package_id = $2`, [H.SHIPMENT_ID, b1.item_id]);
    assert.ok((await owned())[0].n > 2, "the box taken in holds its items");

    await assert.rejects(tx((t) => saveMod.deleteShipment(t, H.SHIPMENT_ID)), (e) => errorCode(e) === "SHIPMENT_TAKEN_IN");
    await tx((t) => saveMod.deleteShipment(t, H.SHIPMENT_ID, { withTakenIn: true }));

    assert.equal((await owned())[0].n, 0, "every box and every item inside one is gone");
    assert.equal((await H.q<{ n: number }>("SELECT COUNT(*)::int AS n FROM item_routes WHERE item_id = $1", [b1.item_id]))[0].n, 0);
    assert.equal((await H.q<{ n: number }>("SELECT COUNT(*)::int AS n FROM shipments WHERE id = $1", [H.SHIPMENT_ID]))[0].n, 0);
  });

  it("10. a return sends up to what was declared less what went out, and closes the shipment once all went", async () => {
    await save([line(ROW1, { quantity: 3 })]);
    const send = (amount: number) => tx((t) => saveMod.recordShipmentSend(t, {
      shipmentId: H.SHIPMENT_ID, items: [{ item_type_id: BOX_TYPE, makat: "111", amount }],
      sentDate: new Date(), sender: { id: null, name: null }, signaturePath: null,
    }));
    const isSent = async () => (await H.q<{ is_sent: boolean }>("SELECT is_sent FROM shipments WHERE id = $1", [H.SHIPMENT_ID]))[0].is_sent;

    await send(2);
    assert.equal(await isSent(), false);
    await assert.rejects(send(2), (e) => errorCode(e) === "SEND_OVER_DECLARED", "only one is left");
    await send(1);
    assert.equal(await isSent(), true);
    await assert.rejects(send(1), /כבר נשלח/, "a sent shipment takes no more returns");
  });

  it("12. two lines of one type and makat share one cap — and the shipment still closes once it is reached", async () => {
    await save([line(ROW1, { quantity: 2 }), line(ROW1, { quantity: 1, cert_row_no: "1b", cert_row_raw: null })]);
    const send = (amount: number) => tx((t) => saveMod.recordShipmentSend(t, {
      shipmentId: H.SHIPMENT_ID, items: [{ item_type_id: BOX_TYPE, makat: "111", amount }],
      sentDate: new Date(), sender: { id: null, name: null }, signaturePath: null,
    }));
    await assert.rejects(send(3), (e) => errorCode(e) === "SEND_OVER_DECLARED");
    await send(2);
    const [row] = await H.q<{ is_sent: boolean }>("SELECT is_sent FROM shipments WHERE id = $1", [H.SHIPMENT_ID]);
    assert.equal(row.is_sent, true, "nothing is left to send");
  });

  it("13. each customer counts its own boxes, from 0001 every day", async () => {
    const a = await enter("A", H.CUSTOMER_ID, 50);
    const b = await enter("B", H.CUSTOMER_ID, 10);
    const c = await enter("C", OTHER_CUSTOMER, 5);
    assert.deepEqual(a.numbers, range(1, 50));
    assert.deepEqual(b.numbers, range(51, 60), "the customer's second shipment of the day goes on");
    assert.deepEqual(c.numbers, range(1, 5), "another customer starts at 0001");
    const [id] = await H.q<{ item_id: string }>("SELECT item_id::text FROM items WHERE shipment_id = $1 LIMIT 1", [c.id]);
    assert.equal(id.item_id.slice(0, 9), `902${localDateParts().datePart}`);
  });

  it("14. a deleted shipment gives its numbers back: entered again it gets them again — unless a later one sits above", async () => {
    const a = await enter("A", H.CUSTOMER_ID, 50);
    await drop(a.id);
    const again = await enter("A", H.CUSTOMER_ID, 50);
    assert.deepEqual(again.numbers, range(1, 50), "the same shipment entered again starts at 0001");

    const b = await enter("B", H.CUSTOMER_ID, 10);
    await drop(again.id);
    const c = await enter("C", H.CUSTOMER_ID, 5);
    assert.deepEqual(b.numbers, range(51, 60));
    assert.deepEqual(c.numbers, range(61, 65), "under a box still in use the numbers stay spent");

    await drop(c.id);
    await drop(b.id);
    const d = await enter("D", H.CUSTOMER_ID, 2);
    assert.deepEqual(d.numbers, range(51, 52), "each delete steps back over its own numbers only: 0001–0050 were freed while 0051–0060 sat above, and stay spent");
  });

  it("15. a box taken in keeps its number spent; the pending ones above it come back", async () => {
    const a = await enter("A", H.CUSTOMER_ID, 3);
    const [first] = await H.q<{ item_id: string }>(
      "SELECT item_id::text FROM items WHERE shipment_id = $1 AND package_id IS NULL ORDER BY item_id LIMIT 1", [a.id]);
    await tx((t) => boxes.intakeBox(t, BigInt(first.item_id)));
    await drop(a.id, true);
    const again = await enter("A", H.CUSTOMER_ID, 3);
    assert.deepEqual(again.numbers, range(2, 4), "0001 was taken in — its files stay keyed by it");
  });

  it("16. a customer's first box of the day starts above the shared counter of that day and above any id of its prefix", async () => {
    const { dateKey, datePart } = localDateParts();
    await H.q("INSERT INTO daily_counters (date_key, counter) VALUES ($1::date, 40)", [dateKey]);
    await H.q(
      `INSERT INTO items (item_id, customer_id, item_type_id, shipment_id, makat, model, manufacturer_name, manufacturer_no)
       VALUES ($1::bigint, $2, $3, $4, 'MK-1', '', '', '')`,
      [`902${datePart}007700`, OTHER_CUSTOMER, BOX_TYPE, H.SHIPMENT_ID],
    );
    assert.deepEqual((await enter("A", H.CUSTOMER_ID, 2)).numbers, range(41, 42), "above the shared counter");
    assert.deepEqual((await enter("B", OTHER_CUSTOMER, 2)).numbers, range(78, 79), "above the id already minted");
  });

  it("11. a send names its shipments once each, every one with lines; the older single body still reads", () => {
    assert.deepEqual(saveMod.readShipmentSends({ shipment_id: 4, items: [{ amount: 1 }] }), [{ shipmentId: 4, items: [{ amount: 1 }] }]);
    assert.equal(saveMod.readShipmentSends({ shipments: [{ shipment_id: 4, items: [{}] }, { shipment_id: 5, items: [{}] }] }).length, 2);
    assert.throws(() => saveMod.readShipmentSends({ shipments: [{ shipment_id: 4, items: [{}] }, { shipment_id: 4, items: [{}] }] }), /פעמיים/);
    assert.throws(() => saveMod.readShipmentSends({ shipments: [{ shipment_id: 4, items: [] }] }), /חסרים/);
    assert.throws(() => saveMod.readShipmentSends({ shipments: [] }), /חסרים/);
  });
});
