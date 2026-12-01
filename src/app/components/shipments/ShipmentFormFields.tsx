"use client";
import React from "react";
import { Controller, type Control, type FieldArrayWithId, type FieldErrors } from "react-hook-form";
import { Alert, Button, DatePicker, IconButton, SearchableCombobox, TextField } from "@/components/ui";
import { Add as AddIcon, Delete as DeleteIcon, QrCodeScanner as QrCodeScannerIcon } from "@/components/ui/icons";
import type { NewShipment } from "@/app/lib/shipments/contract";
import type { DirectoryWorker } from "@/lib/users/rules";
import { certSummary, dateInputValue, lineIsEmpty, type ShipmentLine } from "@/app/lib/shipments/form";
import NewPackageTypeDialog, { type CreatedPackageType } from "@/app/components/packages/NewPackageTypeDialog";

/** The pieces the shipment forms (new, edit, return) share, drawn the same in each. */

type BoxTypeOption = { id: number; name: string };

/** A line's box type: the list of package types, whose last row creates a missing one from what
 *  was typed (NewPackageTypeDialog, opened by the section). */
function BoxTypeField({ itemTypes, value, onChange, onCreate, error, helperText, index }: {
    itemTypes: BoxTypeOption[];
    value: number | undefined;
    onChange: (id: number) => void;
    onCreate: (typed: string) => void;
    error: boolean;
    helperText: string | undefined;
    index: number;
}) {
    const [typed, setTyped] = React.useState("");
    const name = typed.trim();
    const exists = itemTypes.some((t) => t.name.trim() === name);
    return (
        <SearchableCombobox<BoxTypeOption>
            options={itemTypes}
            getOptionLabel={(option) => option.name}
            isOptionEqualToValue={(o, v) => o.id === v.id}
            value={itemTypes.find((t) => t.id === value) || null}
            onChange={(newValue) => onChange(newValue?.id ?? 0)}
            onInputChange={(_e, v, reason) => { if (reason === "input") setTyped(v); else if (reason === "reset") setTyped(""); }}
            placeholder="סוג מארז"
            ariaLabel={`סוג מארז, שורה ${index + 1}`}
            error={error}
            helperText={helperText}
            listFooter={exists ? null : (
                <button type="button" className="itp-create" onClick={() => onCreate(name)}>
                    <AddIcon fontSize={15} aria-hidden />
                    {name ? <>צור סוג מארז חדש <bdi>&quot;{name}&quot;</bdi></> : "צור סוג מארז חדש"}
                </button>
            )}
        />
    );
}

/** A form's save that got no answer (failureText's `noAnswer`): what is typed stays in the form. */
export const SHIPMENT_FORM_NO_ANSWER = "אין תקשורת עם השרת. בדוק את החיבור ונסה שוב — הפרטים שהזנת נשמרו בטופס.";

/** Under a package line that came from the certificate. */
function LineCertNote({ line }: { line: ShipmentLine | undefined }) {
    const text = certSummary(line);
    return text ? <div className="shp-items-cert">{text}</div> : null;
}

/** The worker field cannot be filled: the login has no employee number. */
export function WorkerUnknownAlert() {
    return (
        <Alert severity="error" sx={{ mb: 2 }}>
            לא ניתן לזהות אותך — לחשבון שלך אין מספר עובד מוגדר. פנה למנהל להוספתו בהגדרות משתמשים.
        </Alert>
    );
}

/** "עובד מקבל" / "עובד מוציא": the worker picker of a form, locked to the
 *  logged-in worker unless a manager fills it (useShipmentWorker). */
export function WorkerField({ label, options, workers, value, onChange, locked, helper }: {
    label: string;
    options: DirectoryWorker[];
    workers: DirectoryWorker[];
    value: number | null | undefined;
    onChange: (worker: DirectoryWorker | null) => void;
    locked: boolean;
    /** The line under the field, when there is one. */
    helper?: string | null;
}) {
    return (
        <div>
            <SearchableCombobox<DirectoryWorker>
                label={label}
                options={options}
                getOptionLabel={(option) => option.worker_name}
                isOptionEqualToValue={(o, v) => o.worker_id === v.worker_id}
                value={workers.find((w) => w.worker_id === value) || null}
                onChange={onChange}
                disabled={locked}
                placeholder={locked ? "מזוהה מההתחברות" : "בחר עובד…"}
            />
            {helper && <div className="sh-field-helper">{helper}</div>}
        </div>
    );
}

/** תאריך משלוח — required; `disabled` while a scanned barcode supplied it. */
export function ShipmentDateField({ control, fieldId, errors, disabled }: {
    control: Control<NewShipment>;
    fieldId: string;
    errors: FieldErrors<NewShipment>;
    disabled?: boolean;
}) {
    return (
        <Controller
            name="shipment_date"
            control={control}
            rules={{ required: "שדה חובה" }}
            render={({ field: { onChange, value } }) => (
                <DatePicker
                    id={`${fieldId}-date`}
                    label="תאריך משלוח"
                    required
                    disabled={disabled}
                    value={value ? dateInputValue(value) : ""}
                    onChange={(iso) => onChange(iso ? new Date(iso) : null)}
                    error={errors.shipment_date?.message}
                />
            )}
        />
    );
}

/** "מארזים במשלוח": the package lines (type, quantity, remove), the buttons
 *  that add them, and the declared total under them. */
export function ShipmentLinesSection({ control, errors, fields, lines, itemTypes, total, onScan, append, remove }: {
    control: Control<NewShipment>;
    errors: FieldErrors<NewShipment>;
    fields: FieldArrayWithId<NewShipment, "shipment_items", "id">[];
    /** The lines as they are now (useWatch). */
    lines: ShipmentLine[] | undefined;
    itemTypes: { id: number; name: string }[];
    total: number;
    onScan: () => void;
    append: (line: ShipmentLine) => void;
    remove: (index: number) => void;
}) {
    // A box type the shipment declares but the system does not have yet: created here, then set on
    // the line it was typed in (`apply`), or — from the section's own button — added as a line.
    const [createFor, setCreateFor] = React.useState<{ name: string; line: number | null; apply: ((id: number) => void) | null } | null>(null);
    const [created, setCreated] = React.useState<{ text: string; warn: boolean } | null>(null);

    const onCreated = (t: CreatedPackageType) => {
        if (createFor?.apply) {
            createFor.apply(t.item_type_id);
        } else {
            // Into the first empty line, else a new one.
            const empty = (lines ?? []).findIndex((l) => lineIsEmpty(l));
            if (empty >= 0) remove(empty);
            append({ item_type_id: t.item_type_id, quantity: 0 });
        }
        setCreated(t.warning
            ? { text: t.warning, warn: true }
            : { text: `סוג המארז "${t.item_type_desc}" נוצר ונבחר במשלוח. נשאר להזין כמות.`, warn: false });
        setCreateFor(null);
    };

    return (
        <>
            <div style={{ marginTop: "var(--space-lg)", borderTop: "1px solid var(--color-hairline)", paddingTop: "var(--space-md)" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-sm)", marginBottom: "var(--space-sm)" }}>
                    <div style={{ fontSize: "var(--text-body)", fontWeight: 600 }}>מארזים במשלוח</div>
                    <div style={{ display: "flex", gap: "var(--space-xs)", flexWrap: "wrap" }}>
                        <Button variant="outlined" size="small" startIcon={<QrCodeScannerIcon fontSize={16} aria-hidden />} onClick={onScan}>
                            סרוק או הזן שורה מהתעודה
                        </Button>
                        <Button variant="outlined" size="small" startIcon={<AddIcon fontSize={16} aria-hidden />} onClick={() => append({ item_type_id: 0, quantity: 0 })}>
                            הוסף סוג מארז
                        </Button>
                        <Button variant="text" size="small" onClick={() => setCreateFor({ name: "", line: null, apply: null })}
                            title="סוג מארז שעוד לא קיים במערכת">
                            סוג מארז חדש
                        </Button>
                    </div>
                </div>
                <div className="shp-items-head" aria-hidden>
                    <span>סוג מארז</span>
                    <span>כמות</span>
                    <span />
                </div>
                {fields.map((item, index) => (
                    <div key={item.id} className="shp-items-row">
                        <div style={{ minWidth: 0 }}>
                            <Controller
                                name={`shipment_items.${index}.item_type_id` as const}
                                control={control}
                                rules={{
                                    // A started line needs its type; 0 is "none", not a type.
                                    validate: (_v, values) => {
                                        const line = values.shipment_items?.[index];
                                        return lineIsEmpty(line) || line?.item_type_id ? true : "יש לבחור סוג מארז";
                                    },
                                    deps: [`shipment_items.${index}.quantity`],
                                }}
                                render={({ field: { onChange, value } }) => (
                                    <BoxTypeField
                                        itemTypes={itemTypes}
                                        value={value}
                                        onChange={onChange}
                                        onCreate={(typed) => setCreateFor({ name: typed, line: index, apply: onChange })}
                                        index={index}
                                        error={!!errors.shipment_items?.[index]?.item_type_id}
                                        helperText={errors.shipment_items?.[index]?.item_type_id?.message}
                                    />
                                )}
                            />
                            <LineCertNote line={lines?.[index]} />
                        </div>

                        <Controller
                            name={`shipment_items.${index}.quantity` as const}
                            control={control}
                            rules={{
                                validate: (_v, values) => {
                                    const line = values.shipment_items?.[index];
                                    if (lineIsEmpty(line)) return true;
                                    const qty = Number(line?.quantity);
                                    return Number.isInteger(qty) && qty >= 1 ? true : "מינימום 1";
                                },
                                deps: [`shipment_items.${index}.item_type_id`],
                            }}
                            render={({ field }) => (
                                <TextField
                                    {...field}
                                    placeholder="כמות"
                                    type="number"
                                    required
                                    size="small"
                                    fullWidth
                                    inputProps={{ "aria-label": `כמות, שורה ${index + 1}`, style: { fontVariantNumeric: "tabular-nums" } }}
                                    value={field.value === 0 ? '' : field.value ?? ''}
                                    onChange={(e) => field.onChange(e.target.value === '' ? 0 : Number(e.target.value))}
                                    error={!!errors.shipment_items?.[index]?.quantity}
                                    helperText={errors.shipment_items?.[index]?.quantity?.message}
                                />
                            )}
                        />
                        {fields.length > 1 ? (
                            <IconButton size="small" color="error" title="הסר שורה" onClick={() => remove(index)}>
                                <DeleteIcon fontSize={16} aria-hidden />
                            </IconButton>
                        ) : <span />}
                    </div>
                ))}
                {created && (
                    <Alert severity={created.warn ? "warning" : "success"} sx={{ mt: 1.5 }} onClose={() => setCreated(null)}>
                        {created.text}
                    </Alert>
                )}
            </div>
            <NewPackageTypeDialog
                open={createFor != null}
                initialName={createFor?.name ?? ""}
                intro={createFor?.line != null
                    ? `אחרי היצירה הוא ייבחר בשורה ${createFor.line + 1} של המשלוח.`
                    : "אחרי היצירה הוא יתווסף כשורה במשלוח."}
                onClose={() => setCreateFor(null)}
                onCreated={onCreated}
            />
            <div style={{ marginTop: "var(--space-md)", display: 'flex', justifyContent: 'flex-end', fontSize: "var(--text-body-sm)", fontWeight: 600 }}>
                <span>
                    סה״כ מארזים (מחושב): <span style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{total}</span>
                </span>
            </div>
        </>
    );
}
