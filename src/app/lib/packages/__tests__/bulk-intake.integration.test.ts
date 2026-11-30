// Bulk intake from the packages board ("קלוט הכל" / "קלוט נבחרים"): several
// pending boxes taken in in one request, each as if its label were scanned
// (bulk-intake.ts → boxes.ts intakeBox). Every box that cannot go in is
// reported with its reason and does not stop the others. Plus the route's
// own checks: the intake permission and the shape of the request.
//
// Runs ONLY with TEST_DATABASE_URL (a throwaway database carrying every
// migration); borrows the write-path harness and its fixture.
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as H from "@/test-support/db-harness";

// The route runs as the local dev user (current-session.ts); DEV_ROLES picks its roles per test.
process.env.IS_DEV = "1";

const BOX_TYPE = H.ITEM_TYPE_PACKAGE_CLOSE; // route [INTAKE, CLOSE], template 2 × IN_BOX
const NO_TEMPLATE_TYPE = H.ITEM_TYPE_PACKAGE; // a package type with no contents defined
const SENT_SHIPMENT = 2;

type Boxes = typeof import("../boxes");
type Bulk = typeof import("../bulk-intake");
let boxes: Boxes;
let bulk: Bulk;
let postBulk: (req: Request) => Promise<Response>;

async function callRoute(body: unknown, roles = "storekeeper") {
  process.env.DEV_ROLES = roles;
  const res = await postBulk(new Request("http://localhost/api/packages/intake/bulk", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json().catch(() => null) };
}

const pendingBoxes = (shipment: number, type: number) =>
  H.q<{ item_id: string }>(
    "SELECT item_id::text FROM items WHERE shipment_id = $1 AND item_type_id = $2 AND package_id IS NULL ORDER BY item_id",
    [shipment, type],
  ).then((rows) => rows.map((r) => r.item_id));
const routed = async (id: string) => (await H.q("SELECT 1 FROM item_routes WHERE item_id = $1", [id])).length === 1;
const memberCount = async (id: string) => (await H.q("SELECT 1 FROM items WHERE package_id = $1", [id])).length;

describe("bulk intake of pending boxes", { skip: H.skipReason() }, () => {
  before(async () => {
    await H.setup();
    boxes = await import("../boxes");
    bulk = await import("../bulk-intake");
    postBulk = (await import("../../../api/packages/intake/bulk/route")).POST as unknown as typeof postBulk;
  });
  after(async () => {
    await H.teardown();
  });

  let good: string[] = []; // 3 boxes of BOX_TYPE in the open shipment
  let noTemplate = "";
  let sent = "";
  beforeEach(async () => {
    await H.resetDb();
    await H.q(
      `INSERT INTO package_contents (package_type_id, item_type_id, quantity, route_number, sort_order) VALUES ($1, $2, 2, 1, 0)`,
      [BOX_TYPE, H.ITEM_TYPE_IN_BOX],
    );
    await H.q(
      `INSERT INTO shipment_items (shipment_id, item_type_id, quantity) VALUES ($1, $2, 3), ($1, $3, 1)`,
      [H.SHIPMENT_ID, BOX_TYPE, NO_TEMPLATE_TYPE],
    );
    // A second shipment whose box was minted, then the shipment went out.
    await H.q(
      `INSERT INTO shipments (id, shipment_code, customer_id, shipment_date, makat, amount, is_sent)
       VALUES ($1, 'SHIP-2', $2, NOW(), 'MK-2', 1, false)`,
      [SENT_SHIPMENT, H.CUSTOMER_ID],
    );
    await H.q(`INSERT INTO shipment_items (shipment_id, item_type_id, quantity) VALUES ($1, $2, 1)`, [SENT_SHIPMENT, BOX_TYPE]);
    await H.h().prisma.$transaction((tx) => boxes.syncShipmentBoxes(tx, H.SHIPMENT_ID));
    await H.h().prisma.$transaction((tx) => boxes.syncShipmentBoxes(tx, SENT_SHIPMENT));
    await H.q("UPDATE shipments SET is_sent = true WHERE id = $1", [SENT_SHIPMENT]);

    good = await pendingBoxes(H.SHIPMENT_ID, BOX_TYPE);
    [noTemplate] = await pendingBoxes(H.SHIPMENT_ID, NO_TEMPLATE_TYPE);
    [sent] = await pendingBoxes(SENT_SHIPMENT, BOX_TYPE);
    assert.equal(good.length, 3);
    assert.ok(noTemplate && sent);
  });

  it("1. takes in every box it can; each refusal is reported with its reason and stops no other box", async () => {
    const [a, b, c] = good;
    // b was scanned in already; one of its items' labels is in the list too.
    await H.h().prisma.$transaction((tx) => boxes.intakeBox(tx, BigInt(b)));
    const [member] = await H.q<{ item_id: string }>("SELECT item_id::text FROM items WHERE package_id = $1 ORDER BY item_id LIMIT 1", [b]);

    const r = await bulk.intakeBoxes([a, sent, b, noTemplate, member.item_id, "not-a-label", "9999999999", c, a]);

    assert.deepEqual(r.taken, [{ id: a, items: 2 }, { id: c, items: 2 }], "the good boxes, in the order asked, a only once");
    assert.deepEqual(
      r.failed.map((f) => [f.id, f.code]),
      [
        [sent, "SHIPMENT_SENT"],
        [b, "ALREADY_TAKEN_IN"],
        [noTemplate, "NO_TEMPLATE"],
        [member.item_id, "NOT_A_PACKAGE"],
        ["not-a-label", "NOT_A_LABEL"],
        ["9999999999", "PACKAGE_NOT_FOUND"],
      ],
    );
    assert.ok(r.failed.every((f) => /[֐-׿]/.test(f.error)), "every reason is written for the worker");

    for (const id of [a, c]) {
      assert.equal(await routed(id), true, `${id} is on its route`);
      assert.equal(await memberCount(id), 2, `${id} holds its template's items`);
    }
    assert.equal(await memberCount(b), 2, "the box taken in before keeps its items — none added");
    for (const id of [sent, noTemplate]) {
      assert.equal(await routed(id), false, `${id} still waits`);
      assert.equal(await memberCount(id), 0);
    }
  });

  it("2. the route: storekeeper takes the list in; without the intake permission nothing moves", async () => {
    const denied = await callRoute({ ids: good }, "tester");
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    for (const id of good) assert.equal(await routed(id), false);

    const ok = await callRoute({ ids: [...good, sent] });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body.taken.map((t: { id: string }) => t.id), good);
    assert.deepEqual(ok.body.failed.map((f: { id: string; code: string }) => [f.id, f.code]), [[sent, "SHIPMENT_SENT"]]);
    for (const id of good) assert.equal(await routed(id), true);
  });

  it("3. the route refuses a request that names no boxes, or too many", async () => {
    for (const body of [{}, { ids: [] }, { ids: "123" }, { ids: [123] }]) {
      const r = await callRoute(body);
      assert.equal(r.status, 400, `${JSON.stringify(body)} → ${JSON.stringify(r.body)}`);
    }
    const tooMany = await callRoute({ ids: Array.from({ length: bulk.MAX_BULK_INTAKE + 1 }, (_, i) => String(i + 1)) });
    assert.equal(tooMany.status, 400);
    assert.match(tooMany.body.error, new RegExp(String(bulk.MAX_BULK_INTAKE)));
  });
});
