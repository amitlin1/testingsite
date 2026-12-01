"use client";
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogTitle, DialogContent, Button, Alert, SearchInput, Skeleton, Tag } from "@/components/ui";
import { formatDuration } from "@/app/lib/datetime";
import { BUSINESS_TZ, businessDay } from "@/lib/time/civil";
import { formatIdText, isNewFormatId } from "@/app/lib/packages/ids";
import type { StationHistoryRow } from "@/app/lib/testing/contract";
import { READ_PER_VISIT } from "@/app/components/screenQuery";
import { loadStationHistory } from "./api";
import { CLOCK_TEXT } from "@/app/lib/dashboard/work-clock";
import "./station-history.css";

const NO_ROWS: StationHistoryRow[] = [];

type StationHistoryDialogProps = {
  open: boolean;
  onClose: () => void;
  stationId: number | null;
  stationName: string | null;
};

// ---- formatting --------------------------------------------------------------------------------

const timeFmt = new Intl.DateTimeFormat("he-IL", {
  timeZone: BUSINESS_TZ, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});
const shortTimeFmt = new Intl.DateTimeFormat("he-IL", { timeZone: BUSINESS_TZ, hour: "2-digit", minute: "2-digit", hour12: false });
const dateFmt = new Intl.DateTimeFormat("he-IL", { timeZone: BUSINESS_TZ, day: "2-digit", month: "2-digit", year: "numeric" });
const dayNameFmt = new Intl.DateTimeFormat("he-IL", { timeZone: BUSINESS_TZ, day: "numeric", month: "long" });
const dayNameYearFmt = new Intl.DateTimeFormat("he-IL", { timeZone: BUSINESS_TZ, day: "numeric", month: "long", year: "numeric" });

const valid = (iso: string | null): Date | null => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
};
const timeText = (iso: string | null) => { const d = valid(iso); return d ? timeFmt.format(d) : "—"; };
const shortTime = (iso: string | null) => { const d = valid(iso); return d ? shortTimeFmt.format(d) : "—"; };
const dateText = (iso: string | null) => { const d = valid(iso); return d ? dateFmt.format(d).replace(/\//g, ".") : ""; };
/** Milliseconds from a to b; null when either is missing. */
const span = (a: string | null, b: string | null): number | null => {
  const x = valid(a), y = valid(b);
  return x && y ? y.getTime() - x.getTime() : null;
};
const durText = (ms: number | null) => (ms == null ? "—" : formatDuration(ms));

/** Net "HH:MM:SS" (working hours only, computed by the server); "—" while the step runs. */
function netText(e: StationHistoryRow): string {
  if (!e.processingStartTime || !e.processingEndTime) return "—";
  return e.netWorkSeconds == null ? CLOCK_TEXT.missingWork : formatDuration(e.netWorkSeconds * 1000);
}

/** The moment a row belongs to: when it ended, else when it started, else when it queued. */
const rowMoment = (e: StationHistoryRow) => e.processingEndTime ?? e.processingStartTime ?? e.queueStartTime;

/** "היום · 1 בדצמבר" / "אתמול · 30 בנובמבר" / "19 בנובמבר 2026"; "ללא תאריך". */
function dayLabel(iso: string | null): string {
  const d = valid(iso);
  if (!d) return "ללא תאריך";
  const day = businessDay(d);
  const today = businessDay();
  const yesterday = businessDay(Date.now() - 86_400_000);
  if (day === today) return `היום · ${dayNameFmt.format(d)}`;
  if (day === yesterday) return `אתמול · ${dayNameFmt.format(d)}`;
  return day.slice(0, 4) === today.slice(0, 4) ? dayNameFmt.format(d) : dayNameYearFmt.format(d);
}

/** The package itself (position 00 of a new-format id), not an item inside it. */
const isBox = (e: StationHistoryRow) => isNewFormatId(e.itemId) && String(e.itemId).endsWith("00");
const titleOf = (e: StationHistoryRow) => e.itemTypeDesc || e.model || "פריט";

function matches(e: StationHistoryRow, q: string): boolean {
  if (!q) return true;
  const hay = [String(e.itemId), e.serialNo, e.makat, e.model, e.itemTypeDesc, e.manufacturerName, e.manufacturerNo]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  // The id is matched with and without the spaces it is shown with.
  return hay.includes(q) || hay.includes(q.replace(/\s+/g, ""));
}

type DayGroup = { key: string; label: string; rows: StationHistoryRow[] };

/** Rows grouped by business day, keeping the server's order (newest first). */
function groupByDay(rows: StationHistoryRow[]): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const e of rows) {
    const at = valid(rowMoment(e));
    const key = at ? businessDay(at) : "none";
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.rows.push(e);
    else groups.push({ key, label: dayLabel(rowMoment(e)), rows: [e] });
  }
  return groups;
}

// ---- the list ----------------------------------------------------------------------------------

function ListRow({ e, selected, onPick }: { e: StationHistoryRow; selected: boolean; onPick: () => void }) {
  const running = !!e.processingStartTime && !e.processingEndTime;
  return (
    <li>
      <button type="button" className="sth-row" aria-current={selected} onClick={onPick} data-log={e.logId}>
        <span className={isBox(e) ? "sth-dot sth-dot--box" : "sth-dot"} aria-hidden />
        <span className="sth-row-main">
          <span className="sth-row-title" style={{ display: "block" }}>{titleOf(e)}</span>
          <span className="sth-row-id sth-num sth-muted" style={{ display: "block" }}>#{formatIdText(e.itemId)}</span>
        </span>
        <span className="sth-row-end">
          <span className="sth-row-time sth-num">{shortTime(rowMoment(e))}</span>
          {running ? (
            <Tag tone="primary">בעבודה</Tag>
          ) : (
            <span className="sth-row-net">
              {CLOCK_TEXT.work.label} <span className="sth-num">{netText(e)}</span>
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

function ListSkeleton() {
  return (
    <div aria-hidden style={{ padding: "8px 12px", display: "flex", flexDirection: "column", gap: 18 }}>
      <Skeleton width={90} height={12} />
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <Skeleton width="60%" height={14} />
          <Skeleton width="45%" height={11} />
        </div>
      ))}
    </div>
  );
}

// ---- the details -------------------------------------------------------------------------------

type Step = { label: string; note: string; at: string | null; node: "off" | "on" | "done" };

function Detail({ e }: { e: StationHistoryRow }) {
  const wait = span(e.queueStartTime, e.processingStartTime);
  const gross = span(e.processingStartTime, e.processingEndTime);
  const done = !!e.processingEndTime;
  const outsideHours = done && e.netWorkSeconds === 0 && (gross ?? 0) > 0;
  const steps: Step[] = [
    { label: "נכנס לתור", note: "ממתין לעמדה", at: e.queueStartTime, node: "on" },
    {
      label: "התחלת עיבוד",
      note: e.processingStartTime ? `אחרי ${durText(wait)} בתור` : "עוד לא התחיל",
      at: e.processingStartTime,
      node: e.processingStartTime ? "on" : "off",
    },
    {
      label: "סיום עיבוד",
      note: done
        ? `${CLOCK_TEXT.wall.label} ${durText(gross)} · ${CLOCK_TEXT.work.label} ${netText(e)}`
        : e.processingStartTime ? "בעבודה עכשיו" : "",
      at: e.processingEndTime,
      node: done ? "done" : "off",
    },
  ];
  const manufacturer = [e.manufacturerName, e.manufacturerNo].filter(Boolean).join(" · ");

  return (
    <div className="sth-detail" aria-live="polite">
      <div className="sth-head">
        <div className="sth-tags">
          <Tag tone={isBox(e) ? "primary" : "neutral"}>{isBox(e) ? "מארז" : "פריט"}</Tag>
          <Tag tone="neutral">שלב {e.currentRouteStep}</Tag>
          {e.workerId ? <Tag tone="neutral">עובד #{e.workerId}</Tag> : null}
        </div>
        <h3 className="sth-title">{titleOf(e)}</h3>
        <div className="sth-id sth-num">#{formatIdText(e.itemId)}</div>
      </div>

      <dl className="sth-kpis">
        <div className="sth-kpi">
          <dt>המתנה בתור</dt>
          <dd className="sth-num">{durText(wait)}</dd>
        </div>
        <div className="sth-kpi" title={CLOCK_TEXT.wall.short}>
          <dt>עיבוד {CLOCK_TEXT.wall.label}</dt>
          <dd className="sth-num">{durText(gross)}</dd>
        </div>
        <div className="sth-kpi sth-kpi--net" title={CLOCK_TEXT.work.short}>
          <dt>עיבוד {CLOCK_TEXT.work.label} (שעות עבודה)</dt>
          <dd className="sth-num">{netText(e)}</dd>
          {outsideHours && <div className="sth-kpi-note">כל העיבוד היה מחוץ לשעות העבודה</div>}
        </div>
      </dl>

      <section aria-labelledby="sth-timeline-title">
        <h4 id="sth-timeline-title" className="sth-section-title">ציר זמן</h4>
        <ol className="sth-timeline">
          {steps.map((s, i) => (
            <li key={s.label} className="sth-step">
              <span className="sth-rail" aria-hidden>
                <span className={s.node === "done" ? "sth-node sth-node--done" : s.node === "on" ? "sth-node sth-node--on" : "sth-node"} />
                {i < steps.length - 1 && <span className="sth-line" />}
              </span>
              <span className="sth-step-body">
                <span>
                  <span className="sth-step-label" style={{ display: "block" }}>{s.label}</span>
                  {s.note && <span className="sth-step-note" style={{ display: "block" }}>{s.note}</span>}
                </span>
                <span className="sth-step-when">
                  <span className="sth-step-time sth-num" style={{ display: "block" }}>{timeText(s.at)}</span>
                  <span className="sth-step-date sth-num" style={{ display: "block" }}>{dateText(s.at)}</span>
                </span>
              </span>
            </li>
          ))}
        </ol>
      </section>

      <dl className="sth-facts">
        <div>
          <dt>מס׳ סידורי</dt>
          <dd className="sth-num">{e.serialNo || "—"}</dd>
        </div>
        <div>
          <dt>מק״ט</dt>
          <dd className="sth-num">{e.makat || "—"}</dd>
        </div>
        <div>
          <dt>דגם</dt>
          <dd>{e.model || "—"}</dd>
        </div>
        <div>
          <dt>יצרן</dt>
          <dd>{manufacturer || "—"}</dd>
        </div>
      </dl>
    </div>
  );
}

// ---- the dialog --------------------------------------------------------------------------------

export default function StationHistoryDialog({
  open,
  onClose,
  stationId,
  stationName,
}: StationHistoryDialogProps) {
  // Read on every opening; "נסה שוב" reads again.
  const historyQ = useQuery({
    queryKey: ["testing", "station-history", stationId],
    enabled: open && stationId != null,
    queryFn: () => loadStationHistory(stationId!),
    ...READ_PER_VISIT,
  });
  // Whatever failed (server, network, a non-JSON reply), the worker gets one Hebrew line that says
  // what happened and what to do — not while "נסה שוב" is on its way.
  const failed = historyQ.isError && !historyQ.isFetching;

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="md">
      <DialogTitle onClose={onClose}>
        <span style={{ display: "flex", alignItems: "baseline", gap: 12, minWidth: 0, flexWrap: "wrap" }}>
          <span>היסטוריית בדיקות</span>
          {stationName && (
            <span style={{ fontSize: "var(--text-body-sm)", fontWeight: "var(--fw-regular)", color: "var(--color-ink-muted-48)" }}>
              {stationName}
            </span>
          )}
        </span>
      </DialogTitle>
      <DialogContent className="sth-body">
        {/* The dialog's content leaves the page when it closes, and the key swaps it for another
            station: each opening starts from a clean search with the newest row picked. */}
        <HistoryBody
          key={stationId ?? "none"}
          rows={historyQ.data ?? NO_ROWS}
          loading={historyQ.isFetching && !historyQ.data}
          failed={failed}
          onRetry={() => void historyQ.refetch()}
        />
      </DialogContent>
    </Dialog>
  );
}

function HistoryBody({
  rows,
  loading,
  failed,
  onRetry,
}: {
  rows: StationHistoryRow[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  const [query, setQuery] = React.useState("");
  const [pickedId, setPickedId] = React.useState<number | null>(null);

  const q = query.trim().toLowerCase();
  const shown = React.useMemo(() => rows.filter((e) => matches(e, q)), [rows, q]);
  const groups = React.useMemo(() => groupByDay(shown), [shown]);
  const picked = shown.find((e) => e.logId === pickedId) ?? shown[0] ?? null;

  // Up / Down walk the list: the next row is picked and gets the focus.
  const listRef = React.useRef<HTMLDivElement>(null);
  const onListKey = (ev: React.KeyboardEvent) => {
    if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
    if (!picked || shown.length === 0) return;
    ev.preventDefault();
    const at = shown.findIndex((e) => e.logId === picked.logId);
    const next = shown[Math.min(shown.length - 1, Math.max(0, at + (ev.key === "ArrowDown" ? 1 : -1)))];
    setPickedId(next.logId);
    listRef.current?.querySelector<HTMLButtonElement>(`[data-log="${next.logId}"]`)?.focus();
  };

  const noHistory = !loading && !failed && rows.length === 0;

  if (failed) {
    return (
      <div className="sth-empty">
        <Alert severity="error" action={<Button size="small" variant="text" onClick={onRetry}>נסה שוב</Button>}>
          לא ניתן לטעון את היסטוריית העמדה. בדוק את החיבור ונסה שוב.
        </Alert>
      </div>
    );
  }
  if (noHistory) return <div className="sth-empty">לא נמצאו בדיקות קודמות לעמדה זו.</div>;

  return (
    <>
      <aside className="sth-list" aria-label="בדיקות">
        <div className="sth-search">
          <SearchInput
            fullWidth
            value={query}
            onChange={(ev) => setQuery(ev.target.value)}
            placeholder="פריט, סידורי, מק״ט…"
            aria-label="חיפוש בהיסטוריה"
            disabled={loading}
          />
        </div>
        <div className="sth-scroll" ref={listRef} onKeyDown={onListKey}>
          {loading ? (
            <ListSkeleton />
          ) : shown.length === 0 ? (
            <div className="sth-list-note">אין תוצאות לחיפוש.</div>
          ) : (
            groups.map((g) => (
              <section key={g.key} aria-label={g.label}>
                <h4 className="sth-day">{g.label}</h4>
                <ul className="sth-rows">
                  {g.rows.map((e) => (
                    <ListRow key={e.logId} e={e} selected={picked?.logId === e.logId} onPick={() => setPickedId(e.logId)} />
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
      </aside>
      {picked ? (
        <Detail e={picked} />
      ) : (
        <div className="sth-empty">{loading ? "" : "בחרו בדיקה מהרשימה כדי לראות פרטים."}</div>
      )}
    </>
  );
}
