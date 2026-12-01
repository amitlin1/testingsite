"use client";
import React from "react";
import { Plus } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { SearchableCombobox } from "@/components/ui";
import { ApiError, sendJson } from "@/lib/api/client";
import { NAME_TAKEN, type ItemTypeSettingsRow } from "@/app/lib/lookups/contract";
import { LOOKUP_KEY } from "@/app/components/lookups";
import "./package-types.css";

/**
 * Picking an item type for a package's contents, with a way out when it does not exist yet: the
 * list's last row creates it from what was typed ("צור סוג פריט חדש"). Used by the contents editor
 * of הגדרות › סוגי פריטים ומארזים and by the new-package-type dialog of the shipment forms.
 */

export type PickableType = { item_type_id: number; item_type_desc: string };

const CREATE_FAILED = "יצירת הסוג נכשלה: אין חיבור לשרת. בדוק את הרשת ונסה שוב.";

/** Why a create was refused, in the words a person reads. */
export function createRefusalText(e: unknown): string {
  if (!(e instanceof ApiError)) return CREATE_FAILED;
  if (e.body.code === NAME_TAKEN) return "כבר יש סוג פריט או מארז בשם הזה";
  return e.message;
}

/**
 * Create an item type — a plain one, or a package type (`isPackage`) with its default route — and
 * wait until every list of item types has been read again, so the new one is there to be picked.
 */
export function useCreateItemType() {
  const queryClient = useQueryClient();
  return React.useCallback(
    async (name: string, opts: { isPackage?: boolean; defaultRoute?: number | null } = {}): Promise<ItemTypeSettingsRow> => {
      const row = await sendJson<ItemTypeSettingsRow>(
        "/api/settings/item-types",
        "POST",
        { item_type_desc: name.trim(), is_package: opts.isPackage === true, default_route_number: opts.defaultRoute ?? null },
        CREATE_FAILED,
      );
      // A package type is an item type: both prefixes hold lists that now miss it.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: LOOKUP_KEY.itemTypes }),
        queryClient.invalidateQueries({ queryKey: LOOKUP_KEY.packageTypes }),
      ]);
      return row;
    },
    [queryClient],
  );
}

export default function ItemTypePicker({
  options,
  value,
  onChange,
  ariaLabel,
  placeholder = "בחר סוג פריט…",
  error,
  helperText,
  denseHeight = 38,
  onCreated,
}: {
  /** Plain item types only: a package type never goes inside a package. */
  options: PickableType[];
  value: number | "";
  onChange: (id: number | "") => void;
  ariaLabel: string;
  placeholder?: string;
  error?: boolean;
  helperText?: string;
  denseHeight?: 44 | 38 | 34;
  /** Told after a type was created here (the host may want to say so). */
  onCreated?: (type: PickableType) => void;
}) {
  const create = useCreateItemType();
  const [typed, setTyped] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [createError, setCreateError] = React.useState("");
  // Types created here stay pickable until the re-read list holds them.
  const [made, setMade] = React.useState<PickableType[]>([]);
  const all = React.useMemo(
    () => options.concat(made.filter((m) => !options.some((o) => o.item_type_id === m.item_type_id))),
    [options, made],
  );

  const name = typed.trim();
  const exists = all.some((o) => o.item_type_desc.trim() === name);

  const createTyped = async () => {
    if (!name || busy) return;
    setBusy(true);
    setCreateError("");
    try {
      const row = await create(name);
      const t = { item_type_id: row.item_type_id, item_type_desc: row.item_type_desc };
      setMade((m) => m.concat([t]));
      onChange(t.item_type_id);
      onCreated?.(t);
      // The list stays open while its input has the focus; leaving it shows the new value.
      (document.activeElement as HTMLElement | null)?.blur();
    } catch (e) {
      setCreateError(createRefusalText(e));
    } finally {
      setBusy(false);
    }
  };

  const footer = name && !exists ? (
    <button type="button" className="itp-create" onClick={() => void createTyped()} disabled={busy}>
      <Plus size={15} strokeWidth={2} aria-hidden />
      {busy ? "יוצר…" : <>צור סוג פריט חדש <bdi>&quot;{name}&quot;</bdi></>}
    </button>
  ) : !name ? (
    <span className="itp-hint">לא מצאת? הקלד שם כדי ליצור סוג פריט חדש</span>
  ) : null;

  return (
    <SearchableCombobox<PickableType>
      dense
      denseHeight={denseHeight}
      options={all}
      value={all.find((t) => t.item_type_id === value) ?? null}
      onChange={(t) => { setCreateError(""); onChange(t ? t.item_type_id : ""); }}
      onInputChange={(_e, v, reason) => { if (reason === "input") setTyped(v); else if (reason === "reset") setTyped(""); }}
      getOptionLabel={(t) => t.item_type_desc}
      isOptionEqualToValue={(a, b) => a.item_type_id === b.item_type_id}
      placeholder={placeholder}
      ariaLabel={ariaLabel}
      listFooter={footer}
      error={error || !!createError}
      helperText={createError || helperText}
    />
  );
}
