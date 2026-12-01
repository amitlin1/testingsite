"use client";
import React from "react";
import { Plus, X } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, TextField } from "@/components/ui";
import { ApiError, sendJson } from "@/lib/api/client";
import { LOOKUP_KEY, useItemTypes } from "@/app/components/lookups";
import { DEFAULT_ROUTE_NUMBER } from "@/app/lib/packages/template-wire";
import ItemTypePicker, { createRefusalText, useCreateItemType, type PickableType } from "./ItemTypePicker";
import "./package-types.css";

/**
 * "סוג מארז חדש": a package type with its name, its default route and — optionally — what is inside
 * it, where an item type that does not exist yet is created on the spot. Opened from the shipment
 * forms (a box type the shipment declares is missing) and from הגדרות › סוגי פריטים ומארזים.
 */

type Line = { key: number; item_type_id: number | ""; quantity: string };

let keySeq = 1;
const newLine = (): Line => ({ key: keySeq++, item_type_id: "", quantity: "1" });
const digits = (s: string) => s.replace(/[^0-9]/g, "");

export type CreatedPackageType = PickableType & {
  /** Set when the type was created but its contents were not saved. */
  warning: string | null;
};

export default function NewPackageTypeDialog({
  open,
  initialName = "",
  intro,
  onClose,
  onCreated,
}: {
  open: boolean;
  /** What was typed where the type was missing. */
  initialName?: string;
  /** One line under the title: what happens after the create. */
  intro?: string;
  onClose: () => void;
  onCreated: (type: CreatedPackageType) => void;
}) {
  const queryClient = useQueryClient();
  const create = useCreateItemType();
  const allTypes = useItemTypes().data;
  const members = React.useMemo<PickableType[]>(
    () => (allTypes ?? []).filter((t) => !t.is_package).map((t) => ({ item_type_id: t.item_type_id, item_type_desc: t.item_type_desc.trim() })),
    [allTypes],
  );

  const [name, setName] = React.useState(initialName);
  const [route, setRoute] = React.useState("");
  const [lines, setLines] = React.useState<Line[]>(() => [newLine()]);
  const [nameError, setNameError] = React.useState("");
  const [lineErrors, setLineErrors] = React.useState<Record<number, string>>({});
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  // Every open starts from what was typed, with one empty line.
  const [openSeen, setOpenSeen] = React.useState(open);
  if (openSeen !== open) {
    setOpenSeen(open);
    if (open) {
      setName(initialName); setRoute(""); setLines([newLine()]);
      setNameError(""); setLineErrors({}); setError("");
    }
  }

  const patch = (key: number, p: Partial<Line>) => {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));
    setLineErrors((errs) => (errs[key] ? { ...errs, [key]: "" } : errs));
  };

  const submit = async () => {
    if (busy) return;
    if (!name.trim()) { setNameError("יש להזין שם לסוג המארז"); return; }
    // A line with no type is a line not filled in: it is dropped, not refused.
    const filled = lines.filter((l) => l.item_type_id !== "");
    const errs: Record<number, string> = {};
    for (const l of filled) if (!Number(l.quantity)) errs[l.key] = "כמות 1 או יותר";
    setLineErrors(errs);
    if (Object.keys(errs).length > 0) return;

    setBusy(true);
    setError("");
    const defaultRoute = route === "" ? null : Number(route);
    let type: PickableType;
    try {
      const row = await create(name, { isPackage: true, defaultRoute });
      type = { item_type_id: row.item_type_id, item_type_desc: row.item_type_desc };
    } catch (e) {
      const text = createRefusalText(e);
      if (e instanceof ApiError && text !== e.message) setNameError(text);
      else setError(text);
      setBusy(false);
      return;
    }

    let warning: string | null = null;
    if (filled.length > 0) {
      try {
        await sendJson(`/api/settings/item-types/${type.item_type_id}/contents`, "PUT", {
          default_route_number: defaultRoute,
          lines: filled.map((l, i) => ({
            item_type_id: l.item_type_id,
            quantity: Number(l.quantity),
            route_number: DEFAULT_ROUTE_NUMBER,
            sort_order: i,
          })),
        }, "שמירת התכולה נכשלה");
        await queryClient.invalidateQueries({ queryKey: LOOKUP_KEY.packageTypes });
      } catch (e) {
        warning = `סוג המארז נוצר, אבל התכולה לא נשמרה (${e instanceof ApiError ? e.message : "אין חיבור לשרת"}). אפשר להשלים אותה בהגדרות › סוגי פריטים ומארזים.`;
      }
    }
    setBusy(false);
    onCreated({ ...type, warning });
  };

  return (
    <Dialog
      open={open}
      onClose={() => { if (!busy) onClose(); }}
      maxWidth={false}
      fullWidth
      PaperProps={{ className: "stp-dialog", style: { maxWidth: 600 } }}
    >
      <DialogTitle onClose={busy ? undefined : onClose}>סוג מארז חדש</DialogTitle>
      <DialogContent>
        {intro && <p className="npt-intro">{intro}</p>}
        <div className="npt-fields">
          <div style={{ flex: "1 1 240px", minWidth: 0 }}>
            <TextField
              autoFocus
              fullWidth
              required
              label="שם סוג המארז"
              value={name}
              onChange={(e) => { setName(e.target.value); if (nameError) setNameError(""); }}
              placeholder="לדוגמה: מארז מחשב נייד"
              error={!!nameError}
              helperText={nameError}
            />
          </div>
          <div style={{ width: 150, flexShrink: 0 }}>
            <TextField
              fullWidth
              label="מסלול ברירת מחדל"
              value={route}
              onChange={(e) => setRoute(digits(e.target.value))}
              placeholder="1"
              inputMode="numeric"
              inputProps={{ style: { textAlign: "center", fontVariantNumeric: "tabular-nums" } }}
            />
          </div>
        </div>

        <div className="npt-contents">
          <div className="npt-contents__head">
            <h3>מה יש בתוך המארז</h3>
            <span>לא חובה</span>
          </div>
          <div className="npt-row npt-row--head" aria-hidden>
            <span>סוג פריט</span><span>כמות</span><span />
          </div>
          {lines.map((l, i) => (
            <div key={l.key} className="npt-row">
              <ItemTypePicker
                options={members}
                value={l.item_type_id}
                onChange={(id) => patch(l.key, { item_type_id: id })}
                ariaLabel={`סוג פריט, שורה ${i + 1}`}
              />
              <TextField
                size="small"
                fullWidth
                value={l.quantity}
                onChange={(e) => patch(l.key, { quantity: digits(e.target.value) })}
                inputMode="numeric"
                error={!!lineErrors[l.key]}
                helperText={lineErrors[l.key] || undefined}
                inputProps={{ "aria-label": `כמות, שורה ${i + 1}`, style: { textAlign: "center", fontVariantNumeric: "tabular-nums" } }}
              />
              <IconButton
                size="small"
                title={`הסרת שורה ${i + 1}`}
                onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : [newLine()]))}
              >
                <X size={16} strokeWidth={1.75} aria-hidden />
              </IconButton>
            </div>
          ))}
          <div>
            <Button variant="text" size="small" onClick={() => setLines((ls) => ls.concat([newLine()]))} startIcon={<Plus size={16} strokeWidth={2} aria-hidden />}>
              הוסף סוג פריט
            </Button>
          </div>
          <p className="npt-note">בלי תכולה המארז ייפתח ריק, והעובד יזין את הפריטים בעמדת הפתיחה. אפשר להשלים אחר כך בהגדרות.</p>
        </div>

        {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button variant="outlined" color="inherit" className="stp-pill" onClick={onClose} disabled={busy}>ביטול</Button>
        <Button className="stp-pill" onClick={() => void submit()} loading={busy}>צור סוג מארז</Button>
      </DialogActions>
    </Dialog>
  );
}
