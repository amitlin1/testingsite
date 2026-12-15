"use client";
import { ACTION_FAILED_TEXT, failureText } from "@/app/components/failureText";
import React from "react";
import NextLink from "next/link";
import { useSearchParams } from "next/navigation";
import { useMutation } from "@tanstack/react-query";
import { Package as PackageIcon, Plus, ScanLine, X } from "lucide-react";
import { itemMatches, packageOwnMatches, type PackageView } from "@/app/lib/packages/contract";
import { scannedLabelId, seq2 } from "@/app/lib/packages/ids";
import { PACKAGES_PARAMS, packageHref } from "@/app/lib/links";
import { Alert, Checkbox, Skeleton, Snackbar, SearchableCombobox } from "@/components/ui";
import PackageScanIntakeDialog from "@/app/components/packages/PackageScanIntakeDialog";
import { useCanIntake } from "@/app/components/packages/useCanIntake";
import PackageDeleteDialog from "@/app/components/packages/PackageDeleteDialog";
import PackageLabelsDialog from "@/app/components/packages/PackageLabelsDialog";
import BarcodeDialog from "@/app/components/BarcodeDialog";
import { fmtDate } from "@/app/components/packages/packageUi";
import { useGlobalScanner } from "@/lib/hooks/useGlobalScanner";
import { useUrlState, useUrlTextField } from "@/lib/hooks/useUrlState";
import PackageRow, { stageOf, type Stage } from "./PackageRow";
import { BulkIntakeBar, BulkIntakeReport, takenText, type BulkProgress } from "./BulkIntakeBar";
import { usePaintSelect } from "./usePaintSelect";
import type { BulkIntakeResult } from "@/app/lib/packages/bulk-intake";
import { sendJson } from "@/lib/api/client";
import { useInvalidatePackages, usePackages, useSentLookup } from "../data";
import { useItemTypes, usePackageTypes, useShipments, type Option } from "@/app/components/lookups";
import { customerLabel, shipmentLabel, urlOfNode, type QueueNode } from "@/app/testing/queue/treeModel";
import {
  boxCustomerKey, boxNodeFromUrl, boxShipmentKey, boxShipmentNode, boxesOfNode, buildBoxTree, nearestBoxNode,
  type BoxCustomerBranch, type BoxShipmentBranch, type BoxTreeSort,
} from "./boxTreeModel";
import PackagesTree, { ShipmentProgress } from "./PackagesTree";
import "@/components/ui/controls.css";
// The tree, the path and the node's head are the testing screen's (one look for both trees).
import "@/app/testing/testing.css";
import "./board.css";

/**
 * /packages — one screen for boxes and the items inside them, as a tree like the testing
 * screen's: customer › shipment beside the list, the open node's path and title above it. A box
 * row expands in place to its items; boxes and items are edited inside their rows; intake,
 * labels, history and the jump to the testing screen are on the row itself.
 *
 * Every filter — the open node (customer / shipment) included — lives in the URL (useUrlState),
 * so the shipments screen can link here open on one shipment and a refresh keeps the view. The
 * data comes through React Query (../data.ts) and refreshes on focus, on a 30s poll and after
 * every change made here.
 */

type TabKey = Stage | "all";
/** In the order of the process (Stage). */
const TABS: { key: TabKey; label: string }[] = [
  { key: "all", label: "הכל" },
  { key: "pending", label: "טרם נקלטו" },
  { key: "test", label: "בתהליך בדיקות" },
  { key: "close", label: "ממתינים לחתימה וסגירה" },
  { key: "sign", label: "הושלמו · ממתינים לחתימת מאשר" },
  { key: "external", label: "הושלמו · ממתינים לאישור גורם חיצוני" },
  { key: "done", label: "הושלמו · ממתינים ליציאה" },
];

/** Boxes per bulk-intake request (the server takes at most MAX_BULK_INTAKE). */
const BULK_CHUNK = 25;

const URL_DEFAULTS = { tab: "test", [PACKAGES_PARAMS.q]: "", customer: "", [PACKAGES_PARAMS.shipment]: "", type: "", step: "" };

function FilterSelect({ value, onChange, options, allLabel, width = 190 }: { value: string; onChange: (v: string) => void; options: Option[]; allLabel: string; width?: number }) {
  return (
    <SearchableCombobox<Option>
      dense
      width={width}
      options={options}
      value={options.find((o) => o.value === value) ?? null}
      onChange={(o) => onChange(o ? o.value : "")}
      getOptionLabel={(o) => o.label}
      isOptionEqualToValue={(a, b) => a.value === b.value}
      placeholder={allLabel}
    />
  );
}

function stepsOf(p: PackageView): string[] {
  const out: string[] = [];
  if (p.status !== "pending" && p.status !== "done" && p.current_step_desc) out.push(p.current_step_desc);
  for (const it of p.items) if ((it.state === "queue" || it.state === "test") && it.step_desc) out.push(it.step_desc);
  return out;
}

export default function PackagesBoard() {
  const sp = useSearchParams();
  const [url, setUrl] = useUrlState(URL_DEFAULTS);
  const invalidate = useInvalidatePackages();

  // The scan field is typed into instantly; the URL follows after a pause.
  const writeQ = React.useCallback((v: string) => setUrl({ q: v }), [setUrl]);
  const [qInput, setQInput] = useUrlTextField(url.q, writeQ);

  // Every active box (the tree's), and the boxes of a shipment the URL names — sent ones included,
  // so a shipment that already went out still shows its history. With no shipment named, both are
  // the same query.
  const activeQ = usePackages("");
  const shipmentQ = usePackages(url.shipment);
  const shipments = useShipments();
  const packageTypes = usePackageTypes();
  const itemTypes = useItemTypes();

  const shipmentList = React.useMemo(() => shipments.data ?? [], [shipments.data]);
  const selectedShipment = shipmentList.find((s) => String(s.id) === url.shipment) ?? null;
  const shipmentBoxes = React.useMemo(() => shipmentQ.data ?? [], [shipmentQ.data]);
  // A shipment that already went out: its boxes are shown for their history only.
  const sentView = !!url.shipment && (selectedShipment?.is_sent === true || (shipmentBoxes.length > 0 && shipmentBoxes.every((p) => p.shipment_is_sent)));
  const packages = sentView ? shipmentQ : activeQ;
  const all = React.useMemo(() => packages.data ?? [], [packages.data]);

  // Type / station first: the tree and the tab counts are counted after them.
  const base = React.useMemo(
    () => all.filter((p) =>
      (url.type === "" || String(p.item_type_id) === url.type) &&
      (url.step === "" || stepsOf(p).includes(url.step)),
    ),
    [all, url.type, url.step],
  );
  const stepOptions = React.useMemo<Option[]>(
    () => [...new Set(all.flatMap(stepsOf))].sort((a, b) => a.localeCompare(b, "he")).map((s) => ({ value: s, label: s })),
    [all],
  );

  // Search / scan: an exact label match wins; otherwise a contains-match on
  // ids, serials, makat, type, customer and shipment. It runs over every
  // stage and every customer — a scanned box is found whatever is open.
  const ql = qInput.trim().toLowerCase();
  const searching = ql.length > 0;
  const { hits, hitPkgs, hitItems, exact } = React.useMemo(() => {
    const hitPkgs = new Set<string>();
    const hitItems = new Set<string>();
    if (!searching) return { hits: base, hitPkgs, hitItems, exact: false };
    const id = scannedLabelId(ql);
    if (id) {
      for (const p of base) {
        if (p.item_id === id) hitPkgs.add(p.item_id);
        for (const it of p.items) if (it.item_id === id) { hitPkgs.add(p.item_id); hitItems.add(it.item_id); }
      }
      if (hitPkgs.size > 0) return { hits: base.filter((p) => hitPkgs.has(p.item_id)), hitPkgs, hitItems, exact: true };
    }
    const out = base.filter((p) => {
      const items = p.items.filter((it) => itemMatches(it, ql));
      items.forEach((it) => hitItems.add(it.item_id));
      const own = packageOwnMatches(p, ql);
      if (items.length > 0) hitPkgs.add(p.item_id);
      return own || items.length > 0;
    });
    return { hits: out, hitPkgs, hitItems, exact: false };
  }, [base, ql, searching]);

  // The tree: where the boxes are (every stage — a tab never reshapes it); while searching, where
  // the matches are. A shipment's progress counts all its boxes.
  const [treeSort, setTreeSort] = React.useState<BoxTreeSort>("age");
  const tree = React.useMemo(() => buildBoxTree(hits, all, treeSort), [hits, all, treeSort]);
  // The open node: a scan that found one box opens its shipment; else the URL's, while the tree
  // still holds it.
  const single = exact && hits.length === 1 ? hits[0] : null;
  const node = React.useMemo<QueueNode>(
    () => (single ? boxShipmentNode(single) : nearestBoxNode(tree, boxNodeFromUrl(url.customer, url.shipment, all))),
    [single, tree, url.customer, url.shipment, all],
  );
  const customer = node.kind === "all" ? undefined : tree.find((c) => c.key === node.customer);
  const shipment = node.kind === "shipment" ? customer?.shipments.find((s) => s.key === node.shipment) : undefined;
  // A node the tree does not hold (a shipment that went out) still has its codes, from its boxes.
  const nodeBox = node.kind === "all" ? undefined : all.find((p) => boxCustomerKey(p) === node.customer && (node.kind === "customer" || boxShipmentKey(p) === node.shipment));
  const customerCode = customer?.code ?? (nodeBox?.customer_code?.trim() || null);
  const shipmentCode = shipment?.code ?? (nodeBox?.shipment_code?.trim() || selectedShipment?.shipment_code || null);
  const pick = (n: QueueNode) => {
    // A scanned box holds the node open: leaving it lets go of the scan.
    if (single) setQInput("");
    setUrl({ ...urlOfNode(n), ...(single ? { q: "" } : {}) });
  };

  // The node's boxes; the tabs count them by stage.
  const nodeBase = React.useMemo(() => boxesOfNode(base, node), [base, node]);
  const list = React.useMemo(() => {
    if (searching) return boxesOfNode(hits, node);
    const tab = url.tab as TabKey;
    return sentView ? nodeBase : nodeBase.filter((p) => tab === "all" || stageOf(p) === tab);
  }, [searching, hits, node, nodeBase, sentView, url.tab]);

  const counts = React.useMemo(() => {
    const c: Record<TabKey, number> = { pending: 0, test: 0, close: 0, sign: 0, external: 0, done: 0, all: nodeBase.length };
    for (const p of nodeBase) c[stageOf(p)]++;
    return c;
  }, [nodeBase]);

  const debouncedQ = url.q.trim();
  const sentLookup = useSentLookup(searching && list.length === 0 && !packages.isLoading && debouncedQ.length >= 4 ? (scannedLabelId(debouncedQ) ?? debouncedQ) : null);

  const [expanded, setExpanded] = React.useState<Set<string>>(() => new Set());
  const toggle = (id: string) => setExpanded((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const canIntake = useCanIntake();
  const [intakeOpen, setIntakeOpen] = React.useState(sp.get(PACKAGES_PARAMS.intake) === "1");
  const [labelsFor, setLabelsFor] = React.useState<PackageView | null>(null);
  const [deleteFor, setDeleteFor] = React.useState<PackageView | null>(null);
  const [barcodeFor, setBarcodeFor] = React.useState<{ id: string } | null>(null);
  const [toast, setToast] = React.useState<{ text: string; error?: boolean; undoId?: string } | null>(null);

  const intake = useMutation({
    mutationFn: (id: string) => sendJson<{ package?: PackageView }>("/api/packages/intake", "POST", { barcode: id }),
    onSuccess: (data, id) => {
      invalidate();
      const p = data.package;
      setToast({ text: p ? `${p.item_type_desc} נקלט · ${p.items.length} פריטים · ממתין בעמדת הפתיחה` : "המארז נקלט", undoId: id });
    },
    onError: (e) => setToast({ text: failureText(e, ACTION_FAILED_TEXT), error: true }),
  });
  const undoIntake = useMutation({
    mutationFn: (id: string) => sendJson(`/api/packages/${id}/intake`, "DELETE"),
    onSuccess: () => { invalidate(); setToast({ text: "הקליטה בוטלה" }); },
    onError: (e) => setToast({ text: failureText(e, ACTION_FAILED_TEXT), error: true }),
  });

  // Bulk intake: the list's pending boxes, picked by their checkboxes (one, or painted by a drag)
  // or all of them, taken in a few at a time, one report at the end.
  const pickable = React.useMemo(
    () => (canIntake && !sentView ? list.filter((p) => p.status === "pending" && !p.shipment_is_sent).map((p) => p.item_id) : []),
    [canIntake, sentView, list],
  );
  const pickableSet = React.useMemo(() => new Set(pickable), [pickable]);
  const paint = usePaintSelect(pickable);
  // Picks the filter now hides are neither counted nor taken in.
  const picked = pickable.filter((id) => paint.selected.has(id));
  const [bulkProgress, setBulkProgress] = React.useState<BulkProgress | null>(null);
  const [bulkReport, setBulkReport] = React.useState<BulkIntakeResult | null>(null);
  const bulk = useMutation({
    mutationFn: async ({ ids, mode }: { ids: string[]; mode: BulkProgress["mode"] }) => {
      const out: BulkIntakeResult = { taken: [], failed: [] };
      setBulkReport(null);
      setBulkProgress({ mode, done: 0, total: ids.length });
      try {
        for (let i = 0; i < ids.length; i += BULK_CHUNK) {
          const part = ids.slice(i, i + BULK_CHUNK);
          const r = await sendJson<BulkIntakeResult>("/api/packages/intake/bulk", "POST", { ids: part }, "הקליטה המרוכזת נכשלה");
          out.taken.push(...r.taken);
          out.failed.push(...r.failed);
          setBulkProgress({ mode, done: i + part.length, total: ids.length });
        }
      } catch (e) {
        // A request refused whole (no connection, no permission): the boxes not answered for yet.
        const answered = new Set([...out.taken, ...out.failed].map((x) => x.id));
        const why = failureText(e, "הקליטה המרוכזת נכשלה");
        for (const id of ids) if (!answered.has(id)) out.failed.push({ id, error: why });
      } finally {
        setBulkProgress(null);
      }
      return out;
    },
    onSuccess: (r) => {
      invalidate();
      paint.clear();
      if (r.failed.length > 0) setBulkReport(r);
      else setToast({ text: `${takenText(r.taken.length)} · ${r.taken.length === 1 ? "ממתין" : "ממתינים"} בעמדת הפתיחה` });
    },
  });
  const bulkBusy = bulkProgress != null;
  const pickColumn = pickable.length > 0;

  // A hardware scan with nothing focused lands in the scan field.
  const scanRef = React.useRef<HTMLInputElement>(null);
  const dialogOpen = intakeOpen || !!labelsFor || !!deleteFor || !!barcodeFor;
  useGlobalScanner((code) => { setQInput(code.trim()); scanRef.current?.focus(); }, !dialogOpen);

  // The search and the filters; the open node is where the user is, not a filter: it stays.
  // Leaving a scan that found one box stays on its shipment (the testing screen's rule).
  const stayOnScanned = () => (single ? urlOfNode(boxShipmentNode(single)) : {});
  const clearSearch = (more: Partial<typeof url> = {}) => { setQInput(""); setUrl({ ...stayOnScanned(), q: "", ...more }); };
  const clearFilters = () => clearSearch({ type: "", step: "" });
  const anyFilter = !!(url.type || url.step || qInput);
  const firstLoad = packages.isLoading && all.length === 0;
  const singleItem = single ? single.items.find((it) => hitItems.has(it.item_id)) : undefined;

  return (
    <div dir="rtl" className="pb-page">
      <div className="pb-head">
        <div>
          <h1 className="pb-title">מארזים ופריטים</h1>
          <p className="pb-sub">כל מארז והפריטים שבתוכו, איפה כל אחד עומד במסלול, ועריכה במקום.</p>
        </div>
        {canIntake && <button type="button" className="pkg-pill pkg-pill--primary pkg-pill--lg" onClick={() => setIntakeOpen(true)}>
          <Plus size={18} strokeWidth={2} aria-hidden />קליטת מארזים
        </button>}
      </div>

      <div className="pb-filters">
        <div className="pb-filter-row">
          <div className="pb-scan">
            <ScanLine size={20} strokeWidth={1.75} className="pb-scan-icon" aria-hidden />
            <input
              ref={scanRef}
              value={qInput}
              onChange={(e) => setQInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape") clearSearch(); }}
              placeholder="סרוק ברקוד מארז או פריט · או הקלד מזהה, סריאלי, מק״ט"
              aria-label="סריקה או חיפוש של מארז או פריט"
              autoComplete="off"
              autoFocus
            />
            {qInput && (
              <button type="button" className="pkg-iconbtn pb-scan-clear" aria-label="ניקוי החיפוש" onClick={() => { clearSearch(); scanRef.current?.focus(); }}>
                <X size={16} strokeWidth={1.75} aria-hidden />
              </button>
            )}
          </div>
          <FilterSelect value={url.type} onChange={(v) => setUrl({ type: v })} options={packageTypes.data ?? []} allLabel="כל סוגי המארז" />
          <FilterSelect value={url.step} onChange={(v) => setUrl({ step: v })} options={stepOptions} allLabel="כל העמדות" />
          <span style={{ marginInlineStart: "auto", display: "inline-flex", alignItems: "center", gap: 16 }}>
            {packages.isFetching && !firstLoad && <span className="pb-note" role="status">מתעדכן…</span>}
            {anyFilter && <button type="button" className="pkg-link" onClick={clearFilters}>ניקוי הסינון</button>}
          </span>
        </div>

        {/* The stage tabs count the open node's boxes. */}
        <div className="pb-tabs">
          <div role="tablist" aria-label="סינון לפי שלב" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {TABS.map((t) => (
              <button key={t.key} type="button" role="tab" className="pb-tab"
                aria-selected={!searching && !sentView && url.tab === t.key}
                onClick={() => clearSearch({ tab: t.key })}>
                {t.label}<span className="pb-tab-count">{firstLoad ? "—" : counts[t.key]}</span>
              </button>
            ))}
          </div>
          {searching && <span className="pb-note" style={{ marginInlineStart: 8 }}>החיפוש רץ על כל השלבים</span>}
        </div>
      </div>

      <div className="tst-board pb-board">
        {firstLoad ? (
          <Skeleton width="100%" height={420} style={{ borderRadius: "var(--r-lg)", flex: "1 1 260px", maxWidth: 330 }} />
        ) : (
          <PackagesTree tree={tree} node={node} total={hits.length} sort={treeSort} onSort={setTreeSort} onPick={pick} />
        )}

        <main className="tst-content">
      {node.kind !== "all" && <BoxCrumbs node={node} customerCode={customerCode} shipmentCode={shipmentCode} onPick={pick} />}

      <BoxNodeHead node={node} customerCode={customerCode} shipmentCode={shipmentCode} shipment={shipment}
        boxes={nodeBase.length} customers={tree.length} shipments={customer?.shipments.length ?? 0} />

      {sentView && (
        <div className="pb-band" role="status">
          <span className="pb-dot" style={{ background: "var(--color-ink-muted-48)" }} aria-hidden />
          המשלוח {selectedShipment?.shipment_code ?? ""} יצא ללקוח{selectedShipment?.shipment_sent_date ? ` ב-${fmtDate(selectedShipment.shipment_sent_date)}` : ""}. המארזים מוצגים לצפייה בהיסטוריה בלבד.
        </div>
      )}

      {searching && !firstLoad && (
        list.length > 0 ? (
          <div className="pb-band pb-band--hit" role="status">
            <span className="pb-dot" style={{ background: "var(--color-primary)" }} aria-hidden />
            {single
              ? <>נמצא: מארז {single.item_id} · {single.item_type_desc}{singleItem ? ` · פריט ${seq2(singleItem.package_seq)} מסומן בתוכו` : ""}{single.status === "pending" ? " · אפשר לקלוט אותו ישירות מהשורה" : ""}</>
              : <>{list.length} מארזים תואמים</>}
          </div>
        ) : sentLookup.data && sentLookup.data.length > 0 ? (
          <div className="pb-band" role="status">
            <span className="pb-dot" style={{ background: "var(--color-ink-muted-48)" }} aria-hidden />
            <span style={{ flex: 1 }}>
              מארז {sentLookup.data[0].item_id} יצא ללקוח עם משלוח {sentLookup.data[0].shipment_code ?? "—"}
              {sentLookup.data[0].shipment_sent_at ? ` ב-${fmtDate(sentLookup.data[0].shipment_sent_at)}` : ""} ולכן לא מוצג כאן. ההיסטוריה שלו נשמרת.
            </span>
            <NextLink href={packageHref(sentLookup.data[0].item_id)} className="pkg-link" style={{ fontWeight: 600 }}>היסטוריית המארז</NextLink>
          </div>
        ) : (
          <div className="pb-band pb-band--miss" role="status">
            <span className="pb-dot" style={{ background: "var(--color-destructive)" }} aria-hidden />
            {sentLookup.isFetching ? "מחפש גם במשלוחים שיצאו…" : "לא נמצא מארז או פריט עם הקוד הזה."}
          </div>
        )
      )}

      {bulkReport && <BulkIntakeReport report={bulkReport} onClose={() => setBulkReport(null)} />}

      {pickColumn && (
        <BulkIntakeBar
          pending={pickable.length}
          picked={picked.length}
          progress={bulkProgress}
          onTakePicked={() => bulk.mutate({ ids: picked, mode: "picked" })}
          onTakeAll={() => bulk.mutate({ ids: pickable, mode: "all" })}
          onClearPicked={paint.clear}
        />
      )}

      <div className={`pb-table${pickColumn ? " pb-table--pick" : ""}${paint.painting ? " pb-table--painting" : ""}`}>
        <div className="pb-table-inner">
          <div className="pb-grid pb-th" aria-hidden>
            {pickColumn && <span />}<span /><span>מזהה המארז</span><span>סוג מארז · לקוח · משלוח</span><span>פריטים</span><span>שלב במסלול · עמדה</span><span>סטטוס</span><span style={{ textAlign: "end" }}>פעולות</span>
          </div>

          {firstLoad && Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="pb-grid pb-pkg-row pb-pkg" aria-hidden>
              <span /><div><Skeleton width={150} height={13} /><Skeleton width={80} height={11} style={{ marginTop: 6 }} /></div>
              <div><Skeleton width={140} height={13} /><Skeleton width={110} height={11} style={{ marginTop: 6 }} /></div>
              <Skeleton width={90} height={12} /><Skeleton width={200} height={10} /><Skeleton width={96} height={24} style={{ borderRadius: 9999 }} /><span />
            </div>
          ))}

          {!firstLoad && groupsOf(node, customer, list).map((g) => (
            <React.Fragment key={g.key}>
              {g.shipment && (
                <div className="pb-group-head">
                  <PackageIcon size={18} strokeWidth={1.75} aria-hidden style={{ color: "var(--color-ink-muted-48)", flexShrink: 0 }} />
                  <span className="pb-group-title">{shipmentLabel(g.shipment.code)}</span>
                  <span className="pb-group-meta">
                    <span className="tst-num">{g.rows.length === 1 ? "מארז אחד" : `${g.rows.length} מארזים`}</span>
                    <ShipmentProgress closed={g.shipment.closed} total={g.shipment.total} width={72} />
                  </span>
                  <button type="button" className="tst-group-open" onClick={() => pick({ kind: "shipment", customer: g.shipment!.customerKey, shipment: g.shipment!.key })}>
                    רק המשלוח הזה
                  </button>
                </div>
              )}
              {g.rows.map((p) => (
                <PackageRow
                  key={p.item_id}
                  pkg={p}
                  expanded={expanded.has(p.item_id) || (searching && (hitItems.size > 0 ? hitPkgs.has(p.item_id) : list.length === 1))}
                  onToggle={() => toggle(p.item_id)}
                  hit={searching && hitPkgs.has(p.item_id)}
                  hitItems={hitItems}
                  itemTypes={itemTypes.data ?? []}
                  onIntake={canIntake ? () => intake.mutate(p.item_id) : undefined}
                  intakeBusy={intake.isPending && intake.variables === p.item_id}
                  onLabels={() => setLabelsFor(p)}
                  onDelete={() => setDeleteFor(p)}
                  onBarcode={(it) => setBarcodeFor({ id: it.item_id })}
                  pickColumn={pickColumn}
                  picked={paint.selected.has(p.item_id) && pickableSet.has(p.item_id)}
                  pick={pickableSet.has(p.item_id) ? (
                    <span className="pb-pick-hit" onPointerDown={bulkBusy ? undefined : (e) => paint.onPickPointerDown(p.item_id, e)}>
                      <Checkbox
                        checked={paint.selected.has(p.item_id)}
                        disabled={bulkBusy}
                        onChange={() => paint.toggle(p.item_id)}
                        aria-label={`בחירת מארז ${p.item_id} לקליטה`}
                      />
                    </span>
                  ) : null}
                />
              ))}
            </React.Fragment>
          ))}

          {packages.isError && !packages.isFetching && (
            <div style={{ padding: 16 }}>
              <Alert severity="error" action={<button type="button" className="pkg-pill pkg-pill--ghost pkg-pill--sm" onClick={() => packages.refetch()}>נסה שוב</button>}>
                טעינת המארזים נכשלה. בדוק את החיבור ונסה שוב.
              </Alert>
            </div>
          )}

          {/* While searching, the band above already says what happened. */}
          {!firstLoad && !packages.isError && list.length === 0 && !searching && (
            <div className="pb-empty">
              {all.length === 0 ? (
                <>
                  <div style={{ fontSize: "var(--text-lead)", fontWeight: 600 }}>{url.shipment ? "אין מארזים במשלוח הזה." : "אין מארזים פעילים."}</div>
                  <div className="pb-note" style={{ marginTop: 4 }}>מארזים נוצרים מהמשלוח וממתינים כאן לקליטה.</div>
                </>
              ) : (
                <>
                  <div style={{ fontSize: "var(--text-lead)", fontWeight: 600 }}>אין מארזים תואמים.</div>
                  <div className="pb-note" style={{ marginTop: 4 }}>נקה את החיפוש או החלף שלב.</div>
                  {anyFilter && <button type="button" className="pkg-pill pkg-pill--ghost pkg-pill--sm" style={{ marginTop: 14 }} onClick={clearFilters}>ניקוי הסינון</button>}
                </>
              )}
            </div>
          )}
        </div>
      </div>
        </main>
      </div>

      <PackageScanIntakeDialog open={canIntake && intakeOpen} onClose={() => setIntakeOpen(false)} onChanged={invalidate} />
      <PackageDeleteDialog open={!!deleteFor} pkg={deleteFor} onClose={() => setDeleteFor(null)} onDeleted={() => { setDeleteFor(null); invalidate(); }} />
      {labelsFor && (
        <PackageLabelsDialog
          open
          onClose={() => setLabelsFor(null)}
          pkg={labelsFor}
        />
      )}
      {barcodeFor && (
        <BarcodeDialog open onClose={() => setBarcodeFor(null)} itemId={barcodeFor.id} />
      )}

      <Snackbar open={!!toast} autoHideDuration={toast?.undoId ? 10000 : 6000} onClose={() => setToast(null)} anchorOrigin={{ vertical: "bottom", horizontal: "center" }}>
        <Alert
          severity={toast?.error ? "error" : "success"}
          action={toast?.undoId ? (
            <button type="button" className="pkg-pill pkg-pill--ghost pkg-pill--sm" disabled={undoIntake.isPending} onClick={() => undoIntake.mutate(toast.undoId!)}>בטל</button>
          ) : undefined}
        >
          {toast?.text}
        </Alert>
      </Snackbar>
    </div>
  );
}

/** The open node's boxes as table groups: a customer's per shipment (in the tree's order, each
 *  under its sub-header), anything else as one group. */
function groupsOf(node: QueueNode, customer: BoxCustomerBranch | undefined, rows: readonly PackageView[]): { key: string; shipment?: BoxShipmentBranch; rows: PackageView[] }[] {
  if (node.kind !== "customer" || !customer) return [{ key: "all", rows: rows.slice() }];
  return customer.shipments
    .map((s) => ({ key: s.key, shipment: s, rows: rows.filter((p) => boxShipmentKey(p) === s.key) }))
    .filter((g) => g.rows.length > 0);
}

/** "כל המארזים ‹ לקוח 214 ‹ משלוח 7731": every step but the last goes back up. */
function BoxCrumbs({ node, customerCode, shipmentCode, onPick }: {
  node: QueueNode;
  customerCode: string | null;
  shipmentCode: string | null;
  onPick: (n: QueueNode) => void;
}) {
  const steps: { label: string; to: QueueNode }[] = [{ label: "כל המארזים", to: { kind: "all" } }];
  if (node.kind !== "all") steps.push({ label: customerLabel(customerCode), to: { kind: "customer", customer: node.customer } });
  if (node.kind === "shipment") steps.push({ label: shipmentLabel(shipmentCode), to: node });
  return (
    <nav aria-label="מיקום בעץ">
      <ol className="tst-crumbs">
        {steps.map((s, i) => (
          <li key={i} style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            {i > 0 && <span aria-hidden className="tst-crumb-sep">‹</span>}
            {i === steps.length - 1
              ? <span aria-current="page"><bdi>{s.label}</bdi></span>
              : <button type="button" onClick={() => onPick(s.to)}>{s.label}</button>}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** The open node's title, what it holds and — a shipment — how many of its boxes are closed. */
function BoxNodeHead({ node, customerCode, shipmentCode, shipment, boxes, customers, shipments }: {
  node: QueueNode;
  customerCode: string | null;
  shipmentCode: string | null;
  shipment: BoxShipmentBranch | undefined;
  boxes: number;
  customers: number;
  shipments: number;
}) {
  const boxText = boxes === 1 ? "מארז אחד" : `${boxes} מארזים`;
  const title = node.kind === "all" ? "כל המארזים" : node.kind === "customer" ? customerLabel(customerCode) : shipmentLabel(shipmentCode);
  const meta = node.kind === "all"
    ? `${boxText} · ${customers === 1 ? "לקוח אחד" : `${customers} לקוחות`}`
    : node.kind === "customer"
      ? `${shipments === 1 ? "משלוח אחד" : `${shipments} משלוחים`} · ${boxText}`
      : `${customerLabel(customerCode)} · ${boxText}`;
  return (
    <div className="tst-head">
      <div style={{ minWidth: 0 }}>
        <h2 className="tst-head-title">{title}</h2>
        <div className="tst-head-meta"><span>{meta}</span></div>
      </div>
      {shipment && shipment.total > 0 && (
        <div className="tst-head-actions">
          <div style={{ minWidth: 200 }}>
            <div className="tst-band-sub tst-num" style={{ fontSize: "var(--text-body-sm)" }}>{shipment.closed} מתוך {shipment.total} המארזים במשלוח נסגרו</div>
            <div className="tst-progress tst-progress--lg" aria-hidden style={{ width: "100%", marginTop: 6 }}>
              <span style={{ width: `${Math.round((shipment.closed / shipment.total) * 100)}%` }} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
