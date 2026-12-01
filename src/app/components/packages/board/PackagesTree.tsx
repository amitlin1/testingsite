"use client";
import * as React from "react";
import { ChevronDown, ChevronLeft, List } from "lucide-react";
import { BUSINESS_TZ } from "@/lib/time/civil";
import { customerLabel, shipmentLabel, type QueueNode } from "@/app/testing/queue/treeModel";
import type { BoxCustomerBranch, BoxShipmentBranch, BoxTreeSort } from "./boxTreeModel";

/**
 * The tree beside the boxes — the testing screen's tree (testing/queue/QueueTree.tsx), in its
 * look and its rules: "כל המארזים", then each customer (by code) with its shipments. A customer
 * opens on a tap and stays open while it is the open node's; its shipments show how many of their
 * boxes are closed. Every row is a real button.
 */
export default function PackagesTree({ tree, node, total, sort, onSort, onPick }: {
  tree: readonly BoxCustomerBranch[];
  node: QueueNode;
  /** Boxes in the view. */
  total: number;
  sort: BoxTreeSort;
  onSort: (s: BoxTreeSort) => void;
  onPick: (n: QueueNode) => void;
}) {
  const current = node.kind === "all" ? null : node.customer;
  // Customers opened by a tap, and the open node's customer closed by one. A new open node shows
  // its own customer open and folds the rest: one path open at a time keeps the tree short.
  const [opened, setOpened] = React.useState<ReadonlySet<string>>(() => new Set());
  const [collapsed, setCollapsed] = React.useState<string | null>(null);
  const [shownCurrent, setShownCurrent] = React.useState(current);
  if (shownCurrent !== current) {
    setShownCurrent(current);
    setOpened(new Set());
    setCollapsed(null);
  }
  const isOpen = (key: string) => (opened.has(key) || key === current) && collapsed !== key;

  // The open node stays in sight: a scan may open a shipment far down the tree.
  const currentRef = React.useRef<HTMLButtonElement>(null);
  const currentKey = node.kind === "all" ? "all" : node.kind === "customer" ? node.customer : `${node.customer}/${node.shipment}`;
  React.useEffect(() => {
    currentRef.current?.scrollIntoView({ block: "nearest" });
  }, [currentKey]);

  const tapCustomer = (c: BoxCustomerBranch) => {
    const selected = node.kind === "customer" && node.customer === c.key;
    if (selected && isOpen(c.key)) {
      setOpened((s) => without(s, c.key));
      setCollapsed(c.key);
      return;
    }
    setOpened((s) => new Set(s).add(c.key));
    setCollapsed(null);
    onPick({ kind: "customer", customer: c.key });
  };

  return (
    <nav className="tst-tree" aria-label="עץ המארזים: לקוחות ומשלוחים">
      <div className="tst-tree-head">
        <h2 className="tst-tree-title">לפי לקוח</h2>
        <div className="tst-seg" role="group" aria-label="מיון הלקוחות">
          <button type="button" aria-pressed={sort === "age"} onClick={() => onSort("age")} title="הלקוח שהמארזים שלו הוותיקים ביותר קודם">ותק</button>
          <button type="button" aria-pressed={sort === "code"} onClick={() => onSort("code")}>קוד לקוח</button>
        </div>
      </div>

      <button type="button" className="tst-node tst-node--all" aria-current={node.kind === "all" ? "true" : undefined} onClick={() => onPick({ kind: "all" })}>
        <List size={20} strokeWidth={1.75} aria-hidden />
        <span className="tst-node-title" style={{ flex: 1 }}>כל המארזים</span>
        <span className="tst-count" aria-label={`${total} מארזים`}>{total}</span>
      </button>

      {tree.length > 0 && <div className="tst-tree-label">לקוחות · {tree.length}</div>}

      <ul className="tst-tree-list">
        {tree.map((c) => {
          const open = isOpen(c.key);
          const groupId = `pb-ships-${c.key}`;
          return (
            <li key={c.key}>
              <button
                type="button"
                className="tst-node"
                aria-expanded={open}
                aria-controls={open ? groupId : undefined}
                aria-current={node.kind === "customer" && node.customer === c.key ? "true" : undefined}
                ref={node.kind === "customer" && node.customer === c.key ? currentRef : undefined}
                onClick={() => tapCustomer(c)}
              >
                {open ? <ChevronDown size={18} strokeWidth={1.75} aria-hidden className="tst-node-chevron" /> : <ChevronLeft size={18} strokeWidth={1.75} aria-hidden className="tst-node-chevron" />}
                <span className="tst-node-main">
                  <span className="tst-node-code" style={{ whiteSpace: "nowrap" }}>{customerLabel(c.code)}</span>
                  <span className="tst-node-sub">
                    {c.shipments.length === 1 ? "משלוח אחד" : `${c.shipments.length} משלוחים`}
                    {c.oldest && <span className="tst-num"> · הוותיק מ-{dayMonth(c.oldest)}</span>}
                  </span>
                </span>
                <span className="tst-node-end">
                  <span className="tst-count">{c.count}</span>
                </span>
              </button>
              {open && (
                <ul id={groupId} className="tst-tree-ships" aria-label={`המשלוחים של ${customerLabel(c.code)}`}>
                  {c.shipments.map((s) => (
                    <li key={s.key}>
                      <ShipmentNode
                        s={s}
                        buttonRef={node.kind === "shipment" && node.customer === c.key && node.shipment === s.key ? currentRef : undefined}
                        current={node.kind === "shipment" && node.customer === c.key && node.shipment === s.key}
                        onPick={() => onPick({ kind: "shipment", customer: c.key, shipment: s.key })}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function ShipmentNode({ s, current, onPick, buttonRef }: { s: BoxShipmentBranch; current: boolean; onPick: () => void; buttonRef?: React.Ref<HTMLButtonElement> }) {
  return (
    <button type="button" ref={buttonRef} className="tst-node tst-node--ship" aria-current={current ? "true" : undefined} onClick={onPick}>
      <span className="tst-node-main">
        <span className="tst-node-title">{shipmentLabel(s.code)}</span>
        <span className="tst-node-meta" title={s.oldest ? `נוצר ${dayMonth(s.oldest)}` : undefined}>
          <ShipmentProgress closed={s.closed} total={s.total} width={56} />
        </span>
      </span>
      <span className="tst-count tst-count--light">{s.count}</span>
    </button>
  );
}

/** "3/10 נסגרו" with its bar: of all the shipment's active boxes, how many are closed. */
export function ShipmentProgress({ closed, total, width }: { closed: number; total: number; width: number }) {
  if (total === 0) return null;
  return (
    <>
      <span className="tst-progress" aria-hidden style={{ width }}><span style={{ width: `${Math.round((closed / total) * 100)}%` }} /></span>
      <span className="tst-num">{closed}/{total} נסגרו</span>
    </>
  );
}

const DAY_MONTH = new Intl.DateTimeFormat("he-IL", { day: "2-digit", month: "2-digit", timeZone: BUSINESS_TZ });
/** "24.11", in the business timezone. */
export const dayMonth = (iso: string) => DAY_MONTH.format(new Date(iso)).replace("/", ".");

function without(s: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(s);
  next.delete(key);
  return next;
}
