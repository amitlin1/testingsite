"use client";
import React from "react";
import { X } from "lucide-react";
import type { BulkIntakeResult } from "@/app/lib/packages/bulk-intake";

/** "מארז אחד" / "5 מארזים". */
export const boxesText = (n: number) => (n === 1 ? "מארז אחד" : `${n} מארזים`);
/** "נקלט מארז אחד" / "נקלטו 5 מארזים". */
export const takenText = (n: number) => (n === 1 ? "נקלט מארז אחד" : `נקלטו ${n} מארזים`);

export type BulkProgress = { mode: "picked" | "all"; done: number; total: number };

/**
 * Above the board's table while it lists boxes waiting for intake: how many
 * wait and how many are picked, "קלוט נבחרים" and "קלוט הכל" (which asks once
 * before it takes in the whole list).
 */
export function BulkIntakeBar({ pending, picked, progress, onTakePicked, onTakeAll, onClearPicked }: {
  /** Boxes waiting for intake in the list as filtered now. */
  pending: number;
  picked: number;
  /** While a bulk intake runs: which button ran it, and boxes sent so far of all of them. */
  progress: BulkProgress | null;
  onTakePicked: () => void;
  onTakeAll: () => void;
  onClearPicked: () => void;
}) {
  const [confirmAll, setConfirmAll] = React.useState(false);
  const busy = progress != null;
  const busyText = progress ? `קולט… ${progress.done}/${progress.total}` : "";

  if (confirmAll && !busy) {
    return (
      <div className="pb-band pb-band--warn pb-bulk" role="group" aria-label="אישור קליטה של כל הרשימה">
        <span style={{ flex: 1 }}>
          {pending === 1
            ? "לקלוט את המארז שממתין לקליטה ברשימה? הוא יעבור לעמדת הפתיחה."
            : `לקלוט את כל ${pending} המארזים שממתינים לקליטה ברשימה? הם יעברו לעמדת הפתיחה.`}
        </span>
        <button type="button" className="pkg-pill pkg-pill--ghost pkg-pill--sm" onClick={() => setConfirmAll(false)}>ביטול</button>
        <button type="button" className="pkg-pill pkg-pill--primary pkg-pill--sm" autoFocus onClick={() => { setConfirmAll(false); onTakeAll(); }}>
          כן, קלוט {boxesText(pending)}
        </button>
      </div>
    );
  }

  return (
    <div className="pb-band pb-bulk" role="group" aria-label="קליטה מרוכזת">
      <span className="pb-dot" style={{ background: "var(--color-warning-ink)" }} aria-hidden />
      <span style={{ flex: 1, minWidth: 0 }}>
        <strong style={{ fontWeight: 600 }}>{boxesText(pending)}</strong> {pending === 1 ? "ממתין" : "ממתינים"} לקליטה ברשימה
        {picked > 0
          ? <> · <strong style={{ fontWeight: 600 }}>{picked}</strong> נבחרו <button type="button" className="pkg-link" style={{ marginInlineStart: 8 }} disabled={busy} onClick={onClearPicked}>ניקוי הבחירה</button></>
          : <span className="pb-note"> · סמנו בתיבה שבתחילת השורה, או לחצו עליה וגררו למעלה או למטה כדי לבחור כמה</span>}
      </span>
      <button type="button" className="pkg-pill pkg-pill--primary pkg-pill--sm" disabled={busy || picked === 0} aria-busy={busy} onClick={onTakePicked}>
        {progress?.mode === "picked" ? busyText : `קלוט נבחרים (${picked})`}
      </button>
      <button type="button" className="pkg-pill pkg-pill--ghost pkg-pill--sm" disabled={busy} aria-busy={busy} onClick={() => setConfirmAll(true)}>
        {progress?.mode === "all" ? busyText : `קלוט הכל (${pending})`}
      </button>
    </div>
  );
}

/** What a bulk intake that did not take everything in left: the count, then each reason with its boxes. */
export function BulkIntakeReport({ report, onClose }: { report: BulkIntakeResult; onClose: () => void }) {
  const byReason = new Map<string, string[]>();
  for (const f of report.failed) byReason.set(f.error, [...(byReason.get(f.error) ?? []), f.id]);
  const n = report.failed.length;
  return (
    <div className="pb-band pb-band--miss pb-bulk-report" role="alert">
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 600 }}>
          {report.taken.length > 0 ? `${takenText(report.taken.length)} · ` : "אף מארז לא נקלט · "}
          {n === 1 ? "מארז אחד לא נקלט:" : `${n} מארזים לא נקלטו:`}
        </div>
        <ul className="pb-bulk-fails">
          {[...byReason].map(([reason, ids]) => (
            <li key={reason}>
              {reason}: {ids.map((id, i) => <React.Fragment key={id}>{i > 0 && ", "}<bdi dir="ltr">{id}</bdi></React.Fragment>)}
            </li>
          ))}
        </ul>
      </div>
      <button type="button" className="pkg-iconbtn" aria-label="סגירת הדיווח" onClick={onClose}><X size={16} strokeWidth={1.75} aria-hidden /></button>
    </div>
  );
}
