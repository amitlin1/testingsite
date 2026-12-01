"use client";
import React from "react";
import { useSession } from "next-auth/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Pencil, Trash2, X } from "lucide-react";
import { ACCESS, can } from "@/lib/auth/roles";
import { ApiError, getArray, sendJson } from "@/lib/api/client";
import { Alert, Button, ConfirmDialog, IconButton, SearchInput, Skeleton, TextField } from "@/components/ui";
import SettingsToolbar from "../components/SettingsToolbar";
import { useSettingsToast } from "../components/useSettingsToast";
import { LOOKUP_KEY } from "@/app/components/lookups";
import type { ItemTypeSettingsRow } from "@/app/lib/lookups/contract";
import type { PackageTypeSummary } from "@/app/lib/packages/template-wire";
import { createRefusalText, useCreateItemType, type PickableType } from "@/app/components/packages/ItemTypePicker";
import NewPackageTypeDialog from "@/app/components/packages/NewPackageTypeDialog";
import BoxTypeCard from "./BoxTypeCard";
import "@/app/components/packages/package-types.css";

/**
 * הגדרות › סוגי פריטים ומארזים — one screen for both (it replaced the separate "סוגי פריטים" and
 * "מארזים" pages; /settings/packages redirects here). The item types on one side, the package types
 * on the other: a package type is an item type flagged is_package, whose card shows what it holds.
 * Picking an item type lists the package types that hold it — any number may. No route rules here:
 * the routes are the testing-routes screen's business.
 *
 * Editing a package type (its contents, its name, a new one, a delete) needs ACCESS.packagesSettings;
 * without it the cards are read-only. ?type={id} opens that package type's editor (the
 * testing-routes screen links here so).
 */

type Sort = "active" | "name";
type DeleteTarget = { kind: "item" | "box"; id: number; name: string };

const byName = (a: string, b: string) => a.localeCompare(b, "he");
const matches = (name: string, q: string) => !q.trim() || name.toLowerCase().includes(q.trim().toLowerCase());
const usageText = (n: number) => (n === 0 ? "לא בשום מארז" : n === 1 ? "במארז אחד" : `ב-${n} מארזים`);

export default function ItemTypesAndPackagesPage() {
  const { data: session } = useSession();
  const canEditBoxes = can(session?.roles, ACCESS.packagesSettings);
  const say = useSettingsToast({ duration: 5000 });
  const queryClient = useQueryClient();
  const createType = useCreateItemType();

  const itemsQ = useQuery({
    queryKey: [...LOOKUP_KEY.itemTypes, "settings"],
    queryFn: () => getArray<ItemTypeSettingsRow>("/api/settings/item-types"),
  });
  const boxesQ = useQuery({
    queryKey: [...LOOKUP_KEY.packageTypes, "settings"],
    queryFn: () => getArray<PackageTypeSummary>("/api/settings/package-types"),
  });
  // Every list of item types and package types in the tab (this screen's, the pickers').
  const reread = React.useCallback(
    () => Promise.all([
      queryClient.invalidateQueries({ queryKey: LOOKUP_KEY.itemTypes }),
      queryClient.invalidateQueries({ queryKey: LOOKUP_KEY.packageTypes }),
    ]),
    [queryClient],
  );

  const [itemQ, setItemQ] = React.useState("");
  const [boxQ, setBoxQ] = React.useState("");
  const [sort, setSort] = React.useState<Sort>("active");
  const [picked, setPicked] = React.useState<number | null>(null);
  // ?type={id}: that package type opens in its editor, scrolled into view once.
  const [linked] = React.useState<number | null>(() => {
    if (typeof window === "undefined") return null;
    const wanted = Number(new URLSearchParams(window.location.search).get("type"));
    return Number.isInteger(wanted) && wanted > 0 ? wanted : null;
  });
  const [editBox, setEditBox] = React.useState<number | null>(linked);
  const scrolledTo = React.useRef<number | null>(null);
  const [newBoxOpen, setNewBoxOpen] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<DeleteTarget | null>(null);
  const [deleting, setDeleting] = React.useState(false);

  const [newItem, setNewItem] = React.useState("");
  const [newItemError, setNewItemError] = React.useState("");
  const [addingItem, setAddingItem] = React.useState(false);
  const [rename, setRename] = React.useState<{ id: number; name: string; error: string; busy: boolean } | null>(null);

  const boxes = React.useMemo(() => boxesQ.data ?? [], [boxesQ.data]);
  const members = React.useMemo<PickableType[]>(
    () => (itemsQ.data ?? [])
      .filter((t) => !t.is_package)
      .map((t) => ({ item_type_id: t.item_type_id, item_type_desc: t.item_type_desc }))
      .sort((a, b) => byName(a.item_type_desc, b.item_type_desc)),
    [itemsQ.data],
  );
  const nameOf = React.useMemo(() => {
    const m = new Map((itemsQ.data ?? []).map((t) => [t.item_type_id, t.item_type_desc]));
    return (id: number) => m.get(id) ?? `סוג ${id}`;
  }, [itemsQ.data]);
  // How many package types hold each item type.
  const usage = React.useMemo(() => {
    const m = new Map<number, number>();
    for (const b of boxes) for (const l of b.lines) m.set(l.item_type_id, (m.get(l.item_type_id) ?? 0) + 1);
    return m;
  }, [boxes]);

  const shownItems = members.filter((t) => matches(t.item_type_desc, itemQ));
  const shownBoxes = boxes
    .filter((b) => matches(b.item_type_desc, boxQ) && (picked == null || b.lines.some((l) => l.item_type_id === picked)))
    .sort((a, b) => (sort === "active" ? b.package_count - a.package_count : 0) || byName(a.item_type_desc, b.item_type_desc));
  const pickedName = picked != null ? nameOf(picked) : "";
  const pickedHits = picked != null ? usage.get(picked) ?? 0 : 0;

  const addItem = async () => {
    const name = newItem.trim();
    if (!name) { setNewItemError("יש להזין שם"); return; }
    setAddingItem(true);
    try {
      await createType(name);
      setNewItem("");
      say(`סוג הפריט "${name}" נוסף`);
    } catch (e) {
      setNewItemError(createRefusalText(e));
    } finally {
      setAddingItem(false);
    }
  };

  const saveRename = async () => {
    if (!rename) return;
    const name = rename.name.trim();
    if (!name) { setRename({ ...rename, error: "יש להזין שם" }); return; }
    setRename({ ...rename, busy: true, error: "" });
    try {
      await sendJson(`/api/settings/item-types/${rename.id}`, "PUT", { item_type_desc: name }, "השמירה נכשלה. נסה שוב.");
      await reread();
      setRename(null);
      say("השם נשמר");
    } catch (e) {
      setRename({ ...rename, busy: false, error: createRefusalText(e) });
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await sendJson(`/api/settings/item-types/${deleteTarget.id}`, "DELETE", undefined, "המחיקה נכשלה. נסה שוב.");
      if (picked === deleteTarget.id) setPicked(null);
      if (editBox === deleteTarget.id) setEditBox(null);
      await reread();
      say(`${deleteTarget.name} נמחק`);
    } catch (e) {
      say(
        !(e instanceof ApiError) ? "המחיקה נכשלה: אין חיבור לשרת. בדוק את הרשת ונסה שוב."
          : e.status === 409 || e.status === 400
            ? (deleteTarget.kind === "box" ? "לא ניתן למחוק: יש במערכת מארזים מהסוג הזה" : "לא ניתן למחוק: הסוג נמצא בתכולה של מארז, או שיש במערכת פריטים מהסוג הזה")
            : e.message,
        "error",
      );
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  };

  const failed = (itemsQ.isError && !itemsQ.data) || (boxesQ.isError && !boxesQ.data);
  const loading = !failed && (!itemsQ.data || !boxesQ.data);

  return (
    <div dir="rtl" style={{ color: "var(--color-ink)" }}>
      <SettingsToolbar
        title="סוגי פריטים ומארזים"
        subtitle="סוגי הפריטים מימין, המארזים משמאל. אותו סוג פריט יכול להיות בכמה מארזים, ובחירה בו מציגה את כולם."
      />

      {failed ? (
        <div className="settings-card settings-error" style={{ marginTop: 22 }}>
          <Alert severity="error">טעינת סוגי הפריטים והמארזים נכשלה. בדוק את החיבור לשרת ונסה שוב.</Alert>
          <Button variant="outlined" color="inherit" size="small" onClick={() => { void itemsQ.refetch(); void boxesQ.refetch(); }}>נסה שוב</Button>
        </div>
      ) : (
        <div className="tps-cols">
          {/* ---------------------------------------------------------- item types --- */}
          <section className="tps-items" aria-labelledby="tps-items-title">
            <div className="tps-items__head">
              <h2 id="tps-items-title" className="tps-col-title">סוגי פריטים</h2>
              {!loading && <span className="tps-col-count">{members.length}</span>}
            </div>
            <div className="tps-items__search">
              <SearchInput fullWidth value={itemQ} onChange={(e) => setItemQ(e.target.value)} placeholder="חיפוש סוג פריט לפי שם" inputProps={{ "aria-label": "חיפוש סוג פריט לפי שם" }} />
            </div>
            {loading ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "0 16px 16px" }} aria-busy="true">
                {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} variant="rounded" height={44} />)}
              </div>
            ) : (
              <ul className="tps-items__list">
                {shownItems.map((t) => {
                  const n = usage.get(t.item_type_id) ?? 0;
                  if (rename?.id === t.item_type_id) {
                    return (
                      <li key={t.item_type_id} className="tps-irow tps-irow--edit"
                        onKeyDown={(e) => { if (e.key === "Enter") void saveRename(); if (e.key === "Escape") setRename(null); }}>
                        <TextField size="small" fullWidth autoFocus value={rename.name} error={!!rename.error} helperText={rename.error || undefined}
                          onChange={(e) => setRename({ ...rename, name: e.target.value, error: "" })}
                          inputProps={{ "aria-label": `שם חדש ל${t.item_type_desc}` }} />
                        <IconButton size="small" className="stp-act" title="שמירת השם" disabled={rename.busy} onClick={() => void saveRename()}>
                          <Check size={15} strokeWidth={2} aria-hidden />
                        </IconButton>
                        <IconButton size="small" className="stp-act stp-act--muted" title="ביטול" disabled={rename.busy} onClick={() => setRename(null)}>
                          <X size={15} strokeWidth={2} aria-hidden />
                        </IconButton>
                      </li>
                    );
                  }
                  const sel = picked === t.item_type_id;
                  return (
                    <li key={t.item_type_id} className={"tps-irow" + (sel ? " tps-irow--sel" : "")}>
                      <button type="button" className="tps-irow__pick" aria-pressed={sel} onClick={() => setPicked(sel ? null : t.item_type_id)}
                        title={sel ? "הצג את כל המארזים" : "הצג את המארזים שהסוג הזה נמצא בהם"}>
                        <span className="tps-irow__name">{t.item_type_desc}</span>
                        <span className="tps-irow__sub">מזהה {t.item_type_id} · {usageText(n)}</span>
                      </button>
                      <span className="tps-irow__acts">
                        <IconButton size="small" className="stp-act" title={`שינוי השם של ${t.item_type_desc}`}
                          onClick={() => setRename({ id: t.item_type_id, name: t.item_type_desc, error: "", busy: false })}>
                          <Pencil size={14} strokeWidth={1.75} aria-hidden />
                        </IconButton>
                        <IconButton size="small" className="stp-act stp-act--muted stp-act--danger" title={`מחיקת ${t.item_type_desc}`}
                          onClick={() => n > 0
                            ? say(`אי אפשר למחוק את "${t.item_type_desc}": הוא נמצא בתכולה של ${n === 1 ? "מארז אחד" : `${n} מארזים`}. הסר אותו קודם מהתכולה.`, "error")
                            : setDeleteTarget({ kind: "item", id: t.item_type_id, name: t.item_type_desc })}>
                          <Trash2 size={14} strokeWidth={1.75} aria-hidden />
                        </IconButton>
                      </span>
                    </li>
                  );
                })}
                {shownItems.length === 0 && (
                  <li className="tps-items__empty">{members.length === 0 ? "עדיין אין סוגי פריטים." : "אין סוג פריט בשם הזה."}</li>
                )}
              </ul>
            )}
            <div className="tps-add" onKeyDown={(e) => { if (e.key === "Enter") void addItem(); }}>
              <TextField size="small" fullWidth value={newItem} placeholder="סוג פריט חדש" error={!!newItemError} helperText={newItemError || undefined}
                onChange={(e) => { setNewItem(e.target.value); if (newItemError) setNewItemError(""); }}
                inputProps={{ "aria-label": "שם סוג פריט חדש" }} />
              <Button variant="outlined" size="small" onClick={() => void addItem()} loading={addingItem}>הוסף</Button>
            </div>
          </section>

          {/* ------------------------------------------------------- package types --- */}
          <section className="tps-boxes" aria-labelledby="tps-boxes-title">
            <div className="tps-boxes__head">
              <h2 id="tps-boxes-title" className="tps-col-title">מארזים</h2>
              {!loading && <span className="tps-col-count">{boxes.length}</span>}
              <div className="tps-boxes__search">
                <SearchInput fullWidth value={boxQ} onChange={(e) => setBoxQ(e.target.value)} placeholder="חיפוש מארז לפי שם" inputProps={{ "aria-label": "חיפוש מארז לפי שם" }} />
              </div>
              <div className="tps-seg" role="group" aria-label="סדר המארזים">
                <button type="button" aria-pressed={sort === "active"} onClick={() => setSort("active")} title="לפי מספר המארזים מהסוג במערכת">הכי פעילים קודם</button>
                <button type="button" aria-pressed={sort === "name"} onClick={() => setSort("name")}>לפי שם</button>
              </div>
              {canEditBoxes && (
                <Button style={{ marginInlineStart: "auto" }} onClick={() => setNewBoxOpen(true)}>סוג מארז חדש</Button>
              )}
            </div>

            {picked != null && (
              <div className="tps-banner" role="status">
                <span className="tps-banner__dot" aria-hidden />
                <span style={{ flex: 1 }}>
                  {pickedHits === 0 ? `${pickedName} לא נמצא עדיין בתכולה של אף מארז.` : `מוצגים המארזים שמכילים ${pickedName} (${pickedHits}).`}
                </span>
                <Button variant="text" size="small" onClick={() => setPicked(null)}>הצג את כל המארזים</Button>
              </div>
            )}

            {loading && [0, 1, 2].map((i) => <Skeleton key={i} variant="rounded" height={112} />)}
            {!loading && shownBoxes.map((b) => (
              <BoxTypeCard
                key={b.item_type_id}
                type={b}
                nameOf={nameOf}
                members={members}
                highlight={picked}
                canEdit={canEditBoxes}
                editing={editBox === b.item_type_id}
                onEdit={() => setEditBox(b.item_type_id)}
                onCloseEdit={() => setEditBox(null)}
                onDelete={() => setDeleteTarget({ kind: "box", id: b.item_type_id, name: b.item_type_desc })}
                onSaved={reread}
                say={say}
                cardRef={b.item_type_id === linked ? (el) => {
                  // Opened from a link (?type=): brought into view once.
                  if (el && scrolledTo.current !== linked) {
                    scrolledTo.current = linked;
                    el.scrollIntoView({ block: "start", behavior: "smooth" });
                  }
                } : undefined}
              />
            ))}
            {!loading && shownBoxes.length === 0 && (
              <div className="tps-boxes__empty">
                {boxes.length === 0 ? "עדיין אין סוגי מארז." : picked != null && !boxQ.trim() ? "אין מארז שמכיל את סוג הפריט הזה." : "אין מארז שתואם לחיפוש."}
              </div>
            )}
          </section>
        </div>
      )}

      <NewPackageTypeDialog
        open={newBoxOpen}
        onClose={() => setNewBoxOpen(false)}
        onCreated={(t) => {
          setNewBoxOpen(false);
          setBoxQ("");
          setPicked(null);
          say(t.warning ?? `סוג המארז "${t.item_type_desc}" נוצר`, t.warning ? "error" : "success");
        }}
      />

      <ConfirmDialog
        open={deleteTarget != null}
        title={deleteTarget?.kind === "box" ? "מחיקת סוג מארז" : "מחיקת סוג פריט"}
        message={deleteTarget ? `למחוק את "${deleteTarget.name}"? פעולה זו אינה ניתנת לביטול.` : ""}
        confirmText="מחק"
        cancelText="ביטול"
        destructive
        busy={deleting}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
