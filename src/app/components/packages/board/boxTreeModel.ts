import type { PackageView } from "@/app/lib/packages/contract";
import { NO_KEY, type QueueNode } from "@/app/testing/queue/treeModel";

/**
 * /packages as a tree — customer › shipment › boxes — the testing screen's tree (testing/queue/
 * treeModel.ts) over the boxes: which customers have boxes in the view, which of their shipments,
 * and the boxes of the node that is open. Pure; the URL holds the open node (customer / shipment).
 *
 * A branch counts the boxes in the view (the stage tab, the type and station filters, a search);
 * a shipment's progress counts every active box of it, whatever the view: how many are closed.
 */

export type BoxTreeSort = "age" | "code";

export type BoxShipmentBranch = {
  key: string;
  customerKey: string;
  code: string | null;
  /** Boxes of it in the view. */
  count: number;
  /** Of all its active boxes, how many are closed (status done) — and how many there are. */
  closed: number;
  total: number;
  /** The earliest created_at of its boxes in the view (the shipment's save). */
  oldest: string | null;
};

export type BoxCustomerBranch = {
  key: string;
  code: string | null;
  count: number;
  oldest: string | null;
  shipments: BoxShipmentBranch[];
};

export const boxCustomerKey = (p: Pick<PackageView, "customer_id">) => (p.customer_id != null ? String(p.customer_id) : NO_KEY);
export const boxShipmentKey = (p: Pick<PackageView, "shipment_id">) => (p.shipment_id != null ? String(p.shipment_id) : NO_KEY);

/** The shipment node a box sits in. */
export const boxShipmentNode = (p: Pick<PackageView, "customer_id" | "shipment_id">): QueueNode =>
  ({ kind: "shipment", customer: boxCustomerKey(p), shipment: boxShipmentKey(p) });

const earlier = (a: string | null, b: string | null): string | null => {
  if (a == null) return b;
  if (b == null) return a;
  return new Date(a).getTime() <= new Date(b).getTime() ? a : b;
};

/** By code (numeric codes in number order); no code last. */
function byCode(a: { code: string | null }, b: { code: string | null }) {
  if (a.code == null || b.code == null) return a.code == null ? (b.code == null ? 0 : 1) : -1;
  return a.code.localeCompare(b.code, "he", { numeric: true });
}

/** The oldest first; then by code. */
function byAge(a: { oldest: string | null; code: string | null }, b: { oldest: string | null; code: string | null }) {
  if (a.oldest !== b.oldest) {
    if (a.oldest == null) return 1;
    if (b.oldest == null) return -1;
    const d = new Date(a.oldest).getTime() - new Date(b.oldest).getTime();
    if (d !== 0) return d;
  }
  return byCode(a, b);
}

/** Customers, each with its shipments, from the boxes in the view (`shown`); a shipment's
 *  progress from every active box (`all`). */
export function buildBoxTree(shown: readonly PackageView[], all: readonly PackageView[], sort: BoxTreeSort): BoxCustomerBranch[] {
  const progress = new Map<string, { closed: number; total: number }>();
  for (const p of all) {
    const id = `${boxCustomerKey(p)}/${boxShipmentKey(p)}`;
    const pr = progress.get(id) ?? { closed: 0, total: 0 };
    pr.total++;
    if (p.status === "done") pr.closed++;
    progress.set(id, pr);
  }

  const customers = new Map<string, BoxCustomerBranch>();
  const shipments = new Map<string, BoxShipmentBranch>();
  for (const p of shown) {
    const ck = boxCustomerKey(p);
    const sk = boxShipmentKey(p);
    let c = customers.get(ck);
    if (!c) {
      c = { key: ck, code: p.customer_code?.trim() || null, count: 0, oldest: null, shipments: [] };
      customers.set(ck, c);
    }
    c.count++;
    c.oldest = earlier(c.oldest, p.created_at);

    const id = `${ck}/${sk}`;
    let s = shipments.get(id);
    if (!s) {
      const pr = progress.get(id) ?? { closed: 0, total: 0 };
      s = { key: sk, customerKey: ck, code: p.shipment_code?.trim() || null, count: 0, closed: pr.closed, total: pr.total, oldest: null };
      shipments.set(id, s);
      c.shipments.push(s);
    }
    s.count++;
    s.oldest = earlier(s.oldest, p.created_at);
  }
  const order = sort === "age" ? byAge : byCode;
  const tree = [...customers.values()].sort(order);
  for (const c of tree) c.shipments.sort(order);
  return tree;
}

/** The node the URL names. A shipment named without its customer (the shipments screen's link)
 *  takes the customer of its boxes; one with no box known stays a shipment of NO_KEY. */
export function boxNodeFromUrl(customer: string, shipment: string, boxes: readonly PackageView[]): QueueNode {
  if (shipment) {
    const one = customer ? null : boxes.find((p) => boxShipmentKey(p) === shipment);
    return { kind: "shipment", customer: customer || (one ? boxCustomerKey(one) : NO_KEY), shipment };
  }
  return customer ? { kind: "customer", customer } : { kind: "all" };
}

/** The node still names a branch of the tree (a filter or a refresh may have emptied it). */
export function boxNodeInTree(tree: readonly BoxCustomerBranch[], node: QueueNode): boolean {
  if (node.kind === "all") return true;
  const c = tree.find((x) => x.key === node.customer);
  if (!c) return false;
  return node.kind === "customer" || c.shipments.some((s) => s.key === node.shipment);
}

/** The node to show for the one asked: itself while the tree holds it; else its customer; else all. */
export function nearestBoxNode(tree: readonly BoxCustomerBranch[], node: QueueNode): QueueNode {
  if (boxNodeInTree(tree, node)) return node;
  if (node.kind === "shipment" && boxNodeInTree(tree, { kind: "customer", customer: node.customer })) return { kind: "customer", customer: node.customer };
  return { kind: "all" };
}

/** The boxes under a node. */
export function boxesOfNode<T extends Pick<PackageView, "customer_id" | "shipment_id">>(boxes: readonly T[], node: QueueNode): T[] {
  if (node.kind === "all") return boxes.slice();
  return boxes.filter((p) => boxCustomerKey(p) === node.customer && (node.kind === "customer" || boxShipmentKey(p) === node.shipment));
}
