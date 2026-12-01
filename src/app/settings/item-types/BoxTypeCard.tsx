"use client";
import React from "react";
import { ChevronDown, ChevronUp, Pencil, Plus, Trash2 } from "lucide-react";
import { Button, IconButton, Tag, TextField } from "@/components/ui";
import { ApiError, sendJson } from "@/lib/api/client";
import { NAME_TAKEN } from "@/app/lib/lookups/contract";
import { DEFAULT_ROUTE_NUMBER, type PackageTypeSummary } from "@/app/lib/packages/template-wire";
import ItemTypePicker, { type PickableType } from "@/app/components/packages/ItemTypePicker";

/**
 * One package type on הגדרות › סוגי פריטים ומארזים: its name, default route, how many boxes of it
 * the system has, and its contents as chips; "עריכה" opens the editor in the card (name, default
 * route, the contents lines). The same item type may sit in any number of package types.
 */

type DraftLine = { key: number; item_type_id: number | ""; quantity: string; route_number: string };
type RowError = { type?: boolean; qty?: boolean };

let keySeq = 1;
const digits = (s: string) => s.replace(/[^0-9]/g, "");
const toDraft = (l: PackageTypeSummary["lines"][number]): DraftLine => ({
  key: keySeq++,
  item_type_id: l.item_type_id,
  quantity: String(l.quantity),
  route_number: l.route_number === DEFAULT_ROUTE_NUMBER ? "" : String(l.route_number),
});

export default function BoxTypeCard({
  type,
  nameOf,
  members,
  highlight,
  canEdit,
  editing,
  onEdit,
  onCloseEdit,
  onDelete,
  onSaved,
  say,
  cardRef,
}: {
  type: PackageTypeSummary;
  nameOf: (itemTypeId: number) => string;
  /** The item types a package may hold (every plain item type). */
  members: PickableType[];
  /** The item type picked in the other column: its chip is marked. */
  highlight: number | null;
  canEdit: boolean;
  editing: boolean;
  onEdit: () => void;
  onCloseEdit: () => void;
  onDelete: () => void;
  /** After a save: the lists are read again. */
  onSaved: () => Promise<unknown>;
  say: (text: string, tone?: "success" | "error") => void;
  cardRef?: React.Ref<HTMLElement>;
}) {
  const kinds = type.lines.length;
  const total = type.lines.reduce((n, l) => n + l.quantity, 0);
  const hit = highlight != null && type.lines.some((l) => l.item_type_id === highlight);

  return (
    <article ref={cardRef} className={"tps-card" + (editing ? " tps-card--edit" : hit ? " tps-card--hit" : "")} aria-label={type.item_type_desc}>
      <div className="tps-card__top">
        <div className="tps-card__title">
          <span className="tps-card__name">{type.item_type_desc}<Tag tone="primary">מארז</Tag></span>
          <span className="tps-card__meta">
            מזהה {type.item_type_id} · מסלול ברירת מחדל {type.default_route_number ?? DEFAULT_ROUTE_NUMBER} · {kinds ? `${kinds} סוגים · ${total} פריטים` : "ללא תכולה"}
          </span>
        </div>
        <div className="tps-card__count" title="מארזים מהסוג הזה במערכת">
          <b>{type.package_count}</b>
          <span>מארזים במערכת</span>
        </div>
        {canEdit && (
          <div className="tps-card__acts">
            <Button variant="outlined" color="inherit" size="small" onClick={editing ? onCloseEdit : onEdit} aria-expanded={editing}
              startIcon={<Pencil size={14} strokeWidth={1.75} aria-hidden />}>
              {editing ? "סגירת העריכה" : "עריכה"}
            </Button>
            <IconButton size="small" className="stp-act stp-act--danger" title={`מחיקת ${type.item_type_desc}`} onClick={onDelete}>
              <Trash2 size={15} strokeWidth={1.75} aria-hidden />
            </IconButton>
          </div>
        )}
      </div>

      {editing ? (
        <BoxTypeEditor type={type} members={members} onCancel={onCloseEdit} onSaved={onSaved} say={say} />
      ) : kinds > 0 ? (
        <ul className="tps-chips" aria-label={`התכולה של ${type.item_type_desc}`}>
          {type.lines.map((l) => (
            <li key={l.item_type_id} className={"tps-chip" + (l.item_type_id === highlight ? " tps-chip--hit" : "")}>
              {nameOf(l.item_type_id)}<small>× {l.quantity}</small>
            </li>
          ))}
        </ul>
      ) : (
        <div className="tps-card__empty">אין תכולה מוגדרת. בקליטה המארז ייפתח ריק והעובד יזין את הפריטים.</div>
      )}
    </article>
  );
}

function BoxTypeEditor({
  type,
  members,
  onCancel,
  onSaved,
  say,
}: {
  type: PackageTypeSummary;
  members: PickableType[];
  onCancel: () => void;
  onSaved: () => Promise<unknown>;
  say: (text: string, tone?: "success" | "error") => void;
}) {
  const [name, setName] = React.useState(type.item_type_desc);
  const [route, setRoute] = React.useState(type.default_route_number == null ? "" : String(type.default_route_number));
  const [draft, setDraft] = React.useState<DraftLine[]>(() => type.lines.map(toDraft));
  const [nameError, setNameError] = React.useState("");
  const [rowErrors, setRowErrors] = React.useState<Record<number, RowError>>({});
  const [saving, setSaving] = React.useState(false);

  const total = draft.reduce((n, r) => n + (Number(r.quantity) || 0), 0);
  const fieldId = React.useId();

  const patchRow = (i: number, patch: Partial<DraftLine>) => setDraft((rows) => rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const clearRowError = (key: number, field: keyof RowError) =>
    setRowErrors((errs) => (errs[key]?.[field] ? { ...errs, [key]: { ...errs[key], [field]: false } } : errs));
  const moveRow = (i: number, dir: -1 | 1) =>
    setDraft((rows) => {
      const to = i + dir;
      if (to < 0 || to >= rows.length) return rows;
      const next = rows.slice();
      const [row] = next.splice(i, 1);
      next.splice(to, 0, row);
      return next;
    });

  const save = async () => {
    if (!name.trim()) { setNameError("יש להזין שם לסוג המארז"); return; }
    const errs: Record<number, RowError> = {};
    let firstMsg: string | null = null;
    draft.forEach((r, i) => {
      const e: RowError = { type: r.item_type_id === "", qty: !Number(r.quantity) };
      if (e.type || e.qty) {
        errs[r.key] = e;
        firstMsg ??= e.type ? `שורה ${i + 1}: יש לבחור סוג פריט` : `שורה ${i + 1}: הכמות חייבת להיות 1 או יותר`;
      }
    });
    const ids = draft.map((r) => r.item_type_id).filter((id) => id !== "");
    if (!firstMsg && new Set(ids).size !== ids.length) firstMsg = "אותו סוג פריט מופיע בתכולה פעמיים. אחד את השורות לשורה אחת עם הכמות הכוללת.";
    setRowErrors(errs);
    if (firstMsg) { say(firstMsg, "error"); return; }

    setSaving(true);
    try {
      if (name.trim() !== type.item_type_desc) {
        try {
          await sendJson(`/api/settings/item-types/${type.item_type_id}`, "PUT", { item_type_desc: name.trim() }, "שמירת השם נכשלה. נסה שוב.");
        } catch (e) {
          if (e instanceof ApiError && e.body.code === NAME_TAKEN) { setNameError("כבר יש סוג פריט או מארז בשם הזה"); return; }
          throw e;
        }
      }
      await sendJson(`/api/settings/item-types/${type.item_type_id}/contents`, "PUT", {
        default_route_number: route === "" ? null : Number(route),
        lines: draft.map((r, i) => ({
          item_type_id: r.item_type_id,
          quantity: Number(r.quantity),
          route_number: r.route_number === "" ? DEFAULT_ROUTE_NUMBER : Number(r.route_number),
          sort_order: i,
        })),
      }, "שמירת התכולה נכשלה. נסה שוב.");
      await onSaved();
      say(`${name.trim()} נשמר`);
      onCancel();
    } catch (e) {
      say(e instanceof ApiError ? e.message : "השמירה נכשלה: אין חיבור לשרת. בדוק את הרשת ונסה שוב.", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="tps-edit" onKeyDown={(e) => { if (e.key === "Escape" && !saving) onCancel(); }}>
      <div className="tps-edit__fields">
        <div style={{ flex: "1 1 240px", maxWidth: 320 }}>
          <TextField fullWidth label="שם סוג המארז" value={name} error={!!nameError} helperText={nameError}
            onChange={(e) => { setName(e.target.value); if (nameError) setNameError(""); }} />
        </div>
        <div style={{ width: 160 }}>
          <TextField fullWidth label="מסלול ברירת מחדל" value={route} placeholder="1" inputMode="numeric"
            onChange={(e) => setRoute(digits(e.target.value))}
            inputProps={{ "aria-describedby": `${fieldId}-route`, style: { textAlign: "center", fontVariantNumeric: "tabular-nums" } }} />
        </div>
        <div id={`${fieldId}-route`} style={{ fontSize: "var(--text-fine)", color: "var(--color-ink-muted-48)", maxWidth: 220, lineHeight: 1.45, paddingBottom: 10 }}>
          ריק פירושו מסלול 1. המסלולים עצמם מוגדרים במסך מסלולי הבדיקה.
        </div>
      </div>

      {draft.length > 0 ? (
        <div className="tps-edit__table">
          <table className="sh-table sh-table--sm" style={{ minWidth: 560 }}>
            <thead>
              <tr>
                <th style={{ width: 92, textAlign: "center" }}>סדר</th>
                <th>סוג פריט</th>
                <th style={{ width: 84, textAlign: "center" }}>כמות</th>
                <th style={{ width: 120, textAlign: "center" }}>מסלול</th>
                <th style={{ width: 52 }} aria-label="פעולות" />
              </tr>
            </thead>
            <tbody>
              {draft.map((r, i) => {
                const err = rowErrors[r.key] ?? {};
                const row = `שורה ${i + 1}`;
                return (
                  <tr key={r.key}>
                    <td>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 2 }}>
                        <IconButton size="small" className="stp-chev" title={`העלה את ${row}`} disabled={i === 0} onClick={() => moveRow(i, -1)}>
                          <ChevronUp size={14} strokeWidth={2} aria-hidden />
                        </IconButton>
                        <span style={{ fontSize: "var(--text-fine)", color: "var(--color-ink-muted-48)", fontVariantNumeric: "tabular-nums", minWidth: 12, textAlign: "center" }}>{i + 1}</span>
                        <IconButton size="small" className="stp-chev" title={`הורד את ${row}`} disabled={i === draft.length - 1} onClick={() => moveRow(i, 1)}>
                          <ChevronDown size={14} strokeWidth={2} aria-hidden />
                        </IconButton>
                      </div>
                    </td>
                    {/* No overflow on this cell: the list is portaled and opens over the rows below. */}
                    <td style={{ minWidth: 190 }}>
                      <ItemTypePicker
                        options={members}
                        value={r.item_type_id}
                        onChange={(id) => { patchRow(i, { item_type_id: id }); clearRowError(r.key, "type"); }}
                        ariaLabel={`סוג פריט, ${row}`}
                        error={!!err.type}
                        helperText={err.type ? "יש לבחור סוג פריט" : undefined}
                      />
                    </td>
                    <td>
                      <input aria-label={`כמות, ${row}`} aria-invalid={err.qty || undefined}
                        className={"set-input set-input--num" + (err.qty ? " set-input--error" : "")}
                        value={r.quantity} inputMode="numeric" style={{ minWidth: 56 }}
                        onChange={(e) => { patchRow(i, { quantity: digits(e.target.value) }); clearRowError(r.key, "qty"); }} />
                    </td>
                    <td>
                      <input aria-label={`מסלול, ${row}`} value={r.route_number} placeholder="1" inputMode="numeric"
                        className={"set-input set-input--num set-input--route" + (r.route_number === "" ? "" : " set-input--route-set")} style={{ minWidth: 76 }}
                        onChange={(e) => patchRow(i, { route_number: digits(e.target.value) })} />
                    </td>
                    <td style={{ textAlign: "center" }}>
                      <IconButton size="small" className="stp-act stp-act--muted stp-act--danger" title={`הסרת ${row}`}
                        onClick={() => setDraft((rows) => rows.filter((_, j) => j !== i))}>
                        <Trash2 size={15} strokeWidth={1.75} aria-hidden />
                      </IconButton>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="tps-card__empty">אין שורות בתכולה. בלי תכולה, טופס הקליטה יפתח מארז ריק והעובד יזין כל פריט ידנית.</div>
      )}

      <div className="tps-edit__foot">
        <Button variant="text" size="small" startIcon={<Plus size={16} strokeWidth={2} aria-hidden />}
          onClick={() => setDraft((rows) => rows.concat([{ key: keySeq++, item_type_id: "", quantity: "1", route_number: "" }]))}>
          הוסף סוג פריט לתכולה
        </Button>
        <span style={{ fontSize: "var(--text-fine)", color: "var(--color-ink-muted-48)", fontVariantNumeric: "tabular-nums" }}>
          {draft.length} שורות · {total} פריטים במארז
        </span>
        <div className="tps-edit__foot-actions">
          <Button variant="outlined" color="inherit" className="stp-pill" onClick={onCancel} disabled={saving}>ביטול</Button>
          <Button className="stp-pill" onClick={() => void save()} loading={saving}>שמור</Button>
        </div>
      </div>
    </div>
  );
}
