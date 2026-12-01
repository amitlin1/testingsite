// /packages as a tree: customer › shipment › boxes, which node a URL names, and what the open
// node shows.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PackageView } from "@/app/lib/packages/contract";
import { NO_KEY } from "@/app/testing/queue/treeModel";
import { boxNodeFromUrl, boxShipmentNode, boxesOfNode, buildBoxTree, nearestBoxNode } from "../boxTreeModel";

const box = (id: string, over: Partial<PackageView> = {}): PackageView => ({
  item_id: id, item_type_id: 20, item_type_desc: "מארז", customer_id: 7, customer_code: "410", customer_name: null,
  shipment_id: 9, shipment_code: "7731", makat: null, model: null, manufacturer_name: null, manufacturer_no: null,
  route_number: 1, current_status: null, current_route_step: 1, current_step_type_id: null, current_step_desc: null,
  station_name: null, route_length: 4, is_finished: false, shipment_is_sent: false, shipment_sent_at: null,
  created_at: "2026-11-24T08:00:00.000Z", opened_at: null, closed_at: null, status: "test", status_label: "בבדיקה",
  items: [], finished_count: 0, awaiting_final_signature: 0, awaiting_external_approval: 0, blocked_by: [],
  template_snapshot: null, opening_sku: null, shipment_item_id: null, cert_row_no: null, cert_serial_no: null,
  ...over,
});

test("boxes group by customer, then shipment; counts are the view's, progress counts every active box", () => {
  const all = [
    box("a"),
    box("b", { status: "done" }),
    box("c", { shipment_id: 10, shipment_code: "7742" }),
    box("d", { customer_id: 8, customer_code: "520", shipment_id: 11, shipment_code: "7728" }),
  ];
  // The view (say the "in testing" tab) holds a, c and d — not the closed b.
  const tree = buildBoxTree(all.filter((p) => p.status !== "done"), all, "code");
  assert.deepEqual(tree.map((c) => [c.code, c.count]), [["410", 2], ["520", 1]]);
  assert.deepEqual(tree[0].shipments.map((s) => [s.code, s.count, s.closed, s.total]), [["7731", 1, 1, 2], ["7742", 1, 0, 1]]);
});

test("by age: the customer whose boxes are oldest first; by code: numeric order", () => {
  const all = [
    box("a", { customer_id: 1, customer_code: "100", created_at: "2026-11-25T08:00:00.000Z" }),
    box("b", { customer_id: 2, customer_code: "20", created_at: "2026-11-20T08:00:00.000Z" }),
  ];
  assert.deepEqual(buildBoxTree(all, all, "age").map((c) => c.code), ["20", "100"]);
  assert.deepEqual(buildBoxTree(all, all, "code").map((c) => c.code), ["20", "100"]);
  const later = [box("a", { customer_id: 1, customer_code: "100", created_at: "2026-11-19T08:00:00.000Z" }), all[1]];
  assert.deepEqual(buildBoxTree(later, later, "age").map((c) => c.code), ["100", "20"]);
});

test("a URL naming only a shipment takes the customer of its boxes", () => {
  const all = [box("a"), box("b", { customer_id: 8, shipment_id: 11 })];
  assert.deepEqual(boxNodeFromUrl("", "11", all), { kind: "shipment", customer: "8", shipment: "11" });
  assert.deepEqual(boxNodeFromUrl("", "99", all), { kind: "shipment", customer: NO_KEY, shipment: "99" });
  assert.deepEqual(boxNodeFromUrl("7", "", all), { kind: "customer", customer: "7" });
  assert.deepEqual(boxNodeFromUrl("", "", all), { kind: "all" });
});

test("a node the tree no longer holds falls back to its customer, then to all", () => {
  const tree = buildBoxTree([box("a")], [box("a")], "code");
  assert.deepEqual(nearestBoxNode(tree, { kind: "shipment", customer: "7", shipment: "9" }), { kind: "shipment", customer: "7", shipment: "9" });
  assert.deepEqual(nearestBoxNode(tree, { kind: "shipment", customer: "7", shipment: "10" }), { kind: "customer", customer: "7" });
  assert.deepEqual(nearestBoxNode(tree, { kind: "customer", customer: "8" }), { kind: "all" });
});

test("the open node's boxes", () => {
  const all = [box("a"), box("b", { shipment_id: 10 }), box("c", { customer_id: 8, shipment_id: 11 })];
  assert.deepEqual(boxesOfNode(all, { kind: "all" }).map((p) => p.item_id), ["a", "b", "c"]);
  assert.deepEqual(boxesOfNode(all, { kind: "customer", customer: "7" }).map((p) => p.item_id), ["a", "b"]);
  assert.deepEqual(boxesOfNode(all, boxShipmentNode(all[1])).map((p) => p.item_id), ["b"]);
});
