"use client";

// The storage tab: what the uploaded images and PDFs take. Everything shows at
// once — nothing needs a click (2026-12-16, the "טבעת" option of the spec).
//
//   strip   active files · on disk · added in the window · look like duplicates ·
//           images vs PDF.
//   ring    inside: by kind (images / PDF / other) and what only the disk holds;
//           outside: each kind by source, and the disk's part split into files
//           deleted in the app and older versions of replaced files. Its 100%
//           is the disk when it was measured, else the live files.
//   months  bytes added each month, images and PDF stacked.
//   users   who uploaded how much.
//
// Definitions: lib/metrics/read/storage.ts (the files), lib/jobs/measure-storage.ts
// (the disk, measured nightly), lib/dashboard/storage.ts (the sums).
//
// Sizes are Latin text ("90.8 MB") inside an RTL page: every one is wrapped in a
// direction isolate (formatBytes), or the unit jumps to the number's other side.

import * as React from "react";

import { Skeleton } from "@/components/ui";
import { useWorkersDirectory } from "@/app/components/lookups";
import { KIND_LABEL, type DriveTone, type FileKind, type StorageView } from "@/app/lib/dashboard/storage";
import DataCard, { IgnoredFiltersPill } from "../_components/DataCard";
import CardInfo from "../_components/CardInfo";
import { EXPLAIN } from "../_lib/explain";
import { EM_DASH, describeIgnoredFilters, formatBytes, formatCount, formatShare } from "../_lib/format";
import type { TabProps } from "./tabTypes";

const KIND_COLOR: Record<FileKind, string> = {
  image: "var(--dash-state-testing)",
  pdf: "var(--dash-state-waiting-items)",
  other: "var(--dash-state-unmapped)",
};
const DISK_COLOR = "var(--dash-storage-disk)";

const MONTH_HE = ["ינו׳", "פבר׳", "מרץ", "אפר׳", "מאי", "יוני", "יולי", "אוג׳", "ספט׳", "אוק׳", "נוב׳", "דצמ׳"];

export default function StorageTab({ data }: TabProps) {
  const storage = data.get("storage");
  const view = storage.data;
  const ignored = describeIgnoredFilters(storage.meta.ignoredFilters);
  const loading = storage.loading && !view;
  // No data and nothing on the way: the request failed (the card's error band
  // says so) or was not sent (a half-picked custom range). Neither is "no files".
  const unavailable = <div className="dash-storage__empty">{EM_DASH}</div>;
  const lower = (body: (v: StorageView) => React.ReactNode) =>
    view ? body(view) : loading ? <Skeleton variant="rectangular" height={170} /> : unavailable;

  return (
    <div className="dash-storage" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", gap: 10 }}>
      <StorageStrip view={view} loading={loading} />

      <DataCard
        title={<>ממה מורכב הנפח<CardInfo explain={EXPLAIN.storageRing} /></>}
        subtitle={view?.disk ? "מתוך כל הדיסק · רחף על הטבעת" : "מתוך הקבצים הפעילים · רחף על הטבעת"}
        right={ignored && <IgnoredFiltersPill text={ignored.text} />}
        error={storage.error}
        onRetry={data.refresh}
      >
        {loading ? (
          <div style={{ padding: 16 }}>
            <Skeleton variant="rectangular" height={300} />
          </div>
        ) : !view ? (
          unavailable
        ) : view.active.files + view.deleted.files > 0 ? (
          <StorageRing view={view} />
        ) : (
          <div className="dash-storage__empty">אין קבצים שמתאימים לסינון</div>
        )}
      </DataCard>

      <div className="dash-storage__pair">
        <DataCard title={<>נוסף בכל חודש<CardInfo explain={EXPLAIN.storageMonths} /></>} subtitle="12 החודשים האחרונים">
          {lower((v) => <MonthBars view={v} />)}
        </DataCard>
        <DataCard title={<>לפי משתמש<CardInfo explain={EXPLAIN.storageUsers} /></>} subtitle="מי העלה כמה · קבצים פעילים">
          {lower((v) => <UploaderBars view={v} />)}
        </DataCard>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The strip
// ---------------------------------------------------------------------------

function measuredWhen(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric" });
  const time = d.toLocaleTimeString("he-IL", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit" });
  return `נמדד ${date} ב־${time}`;
}

function StorageStrip({ view, loading }: { view: StorageView | null; loading: boolean }) {
  const active = view?.active.bytes ?? 0;
  const images = view?.kinds.find((k) => k.kind === "image")?.bytes ?? 0;
  const pdf = view?.kinds.find((k) => k.kind === "pdf")?.bytes ?? 0;

  const diskNote = !view
    ? ""
    : view.filtered
      ? "הדיסק נמדד לכל המערכת, בלי סינון"
      : view.disk
        ? `מזה ${formatBytes(view.disk.onlyOnDisk)} גרסאות ומחוקים`
        : "עדיין לא נמדד · המדידה רצה כל לילה ב־02:00";

  const drive = view?.drive ?? null;
  const driveNote = !view
    ? ""
    : drive
      ? drive.stale
        ? `המדידה ישנה · ${measuredWhen(drive.measuredAt)}`
        : `${formatShare(drive.freeBytes, drive.totalBytes)} פנוי מתוך ${formatBytes(drive.totalBytes)}`
      : "לא נמדד · צריך להתקין את המשימה בשרת ה־DB";

  const cells: Array<{
    label: string;
    explain: (typeof EXPLAIN)[keyof typeof EXPLAIN];
    value: string;
    note: string;
    /** On hover: when the number was measured. */
    title?: string;
    hot?: boolean;
    /** The drive cell: how full it is (0..1) and how worried to look. */
    meter?: { used: number; tone: DriveTone; stale: boolean };
  }> = [
    {
      // First, at the start edge: the one number that says whether space can run out.
      label: drive ? `פנוי בכונן ${drive.drive}` : "פנוי בכונן",
      explain: EXPLAIN.storageDrive,
      value: drive ? formatBytes(drive.freeBytes) : EM_DASH,
      note: driveNote,
      title: drive ? `${measuredWhen(drive.measuredAt)} · כל שעה, בשרת ה־DB` : undefined,
      meter: drive ? { used: 1 - drive.freeShare, tone: drive.tone, stale: drive.stale } : undefined,
    },
    {
      label: "קבצים פעילים",
      explain: EXPLAIN.storageActive,
      value: view ? formatBytes(active) : EM_DASH,
      note: view ? `${formatCount(view.active.files)} קבצים` : "",
    },
    {
      label: "בדיסק",
      explain: EXPLAIN.storageDisk,
      value: view?.disk ? formatBytes(view.disk.bytes) : EM_DASH,
      note: diskNote,
      title: view?.disk ? `${measuredWhen(view.disk.measuredAt)} · כל לילה ב־02:00` : undefined,
    },
    {
      label: "נוסף בטווח",
      explain: EXPLAIN.storageWindow,
      value: view ? formatBytes(view.window.bytes) : EM_DASH,
      note: view ? `${formatCount(view.window.files)} קבצים` : "",
    },
    {
      label: "נראים ככפילויות",
      explain: EXPLAIN.storageDuplicates,
      value: view ? formatBytes(view.duplicates.bytes) : EM_DASH,
      note: view
        ? view.duplicates.extraFiles === 0
          ? "לא נמצאו"
          : `${formatCount(view.duplicates.extraFiles)} עותקים · ${formatShare(view.duplicates.bytes, active)} מהנפח`
        : "",
      hot: (view?.duplicates.extraFiles ?? 0) > 0,
    },
    {
      label: "תמונות מול PDF",
      explain: EXPLAIN.storageKinds,
      value: view && active > 0 ? formatShare(images, active) : EM_DASH,
      note: view && active > 0 ? `תמונות · PDF: ${formatBytes(pdf)}` : "",
    },
  ];

  return (
    <div className="dash-strip dash-storage__strip">
      {cells.map((cell) => (
        <div
          key={cell.explain.title}
          className={[
            "dash-storage__cell",
            cell.hot ? "dash-storage__cell--hot" : "",
            cell.meter && cell.meter.tone !== "ok" ? `dash-storage__cell--${cell.meter.tone}` : "",
            cell.meter?.stale ? "dash-storage__cell--stale" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          title={cell.title}
        >
          <div className="dash-storage__cell-label">
            {cell.label}
            <span className="clock-info-icon--on-dark">
              <CardInfo explain={cell.explain} />
            </span>
          </div>
          <div className="dash-storage__cell-value">
            {loading ? <Skeleton variant="text" width={70} height={26} animation="pulse" /> : cell.value}
          </div>
          {cell.meter && !loading && (
            <div
              className="dash-storage__meter"
              role="meter"
              aria-label="כמה מהכונן תפוס"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(cell.meter.used * 100)}
            >
              <i style={{ width: `${Math.max(1, cell.meter.used * 100)}%` }} />
            </div>
          )}
          <div className="dash-storage__cell-note">{loading ? "" : cell.note}</div>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The ring
// ---------------------------------------------------------------------------

interface Segment {
  id: string;
  label: string;
  bytes: number;
  files: number | null;
  color: string;
  /** The inner slice this one belongs to: its id, or its own for an inner slice. */
  group: string;
}

function ringSegments(view: StorageView): { inner: Segment[]; outer: Segment[]; total: number } {
  const inner: Segment[] = [];
  const outer: Segment[] = [];
  for (const k of view.kinds) {
    inner.push({ id: k.kind, label: k.label, bytes: k.bytes, files: k.files, color: KIND_COLOR[k.kind], group: k.kind });
    k.sources.forEach((s, j) =>
      outer.push({
        id: `${k.kind}:${s.key}`,
        label: `${k.label} · ${s.label}`,
        bytes: s.bytes,
        files: s.files,
        color: `color-mix(in srgb, ${KIND_COLOR[k.kind]} ${Math.max(28, 88 - j * 22)}%, white)`,
        group: k.kind,
      }),
    );
  }
  const disk = view.disk;
  if (disk && disk.onlyOnDisk > 0) {
    inner.push({ id: "disk", label: "רק בדיסק", bytes: disk.onlyOnDisk, files: null, color: DISK_COLOR, group: "disk" });
    if (disk.deletedPart > 0)
      outer.push({
        id: "disk:deleted",
        label: "רק בדיסק · נמחקו במערכת",
        bytes: disk.deletedPart,
        files: view.deleted.files,
        color: `color-mix(in srgb, ${DISK_COLOR} 85%, white)`,
        group: "disk",
      });
    if (disk.versionsPart > 0)
      outer.push({
        id: "disk:versions",
        label: "רק בדיסק · גרסאות ישנות וקבצים לא רשומים",
        bytes: disk.versionsPart,
        files: null,
        color: `color-mix(in srgb, ${DISK_COLOR} 55%, white)`,
        group: "disk",
      });
  }
  const total = disk ? Math.max(disk.bytes, view.active.bytes) : view.active.bytes;
  return { inner, outer, total };
}

/** An annular sector, angles clockwise from 12 o'clock. */
function arcPath(c: number, r0: number, r1: number, a0: number, a1: number): string {
  const p = (r: number, a: number) => `${(c + r * Math.sin(a)).toFixed(2)},${(c - r * Math.cos(a)).toFixed(2)}`;
  // A full circle cannot be one arc: stop a hair short of it.
  const end = Math.min(a1, a0 + Math.PI * 2 - 1e-4);
  const large = end - a0 > Math.PI ? 1 : 0;
  return `M${p(r1, a0)}A${r1},${r1} 0 ${large} 1 ${p(r1, end)}L${p(r0, end)}A${r0},${r0} 0 ${large} 0 ${p(r0, a0)}Z`;
}

/** Slices too thin to see are drawn at this many radians, so they can still be hovered. */
const MIN_ANGLE = 0.012;

function StorageRing({ view }: { view: StorageView }) {
  const { inner, outer, total } = React.useMemo(() => ringSegments(view), [view]);
  // Held by id, not by object: a 60-second refresh brings new segments, and the
  // center must show the new numbers of the slice under the pointer.
  const [hoverId, setHoverId] = React.useState<string | null>(null);
  const hover = hoverId === null ? null : (inner.find((s) => s.id === hoverId) ?? outer.find((s) => s.id === hoverId) ?? null);
  const setHover = (s: Segment | null) => setHoverId(s?.id ?? null);

  const S = 360;
  const c = S / 2;
  const lay = (segs: Segment[], r0: number, r1: number) => {
    let a = 0;
    return segs.map((s) => {
      const a1 = a + (total > 0 ? (s.bytes / total) * Math.PI * 2 : 0);
      const d = arcPath(c, r0, r1, a, Math.max(a1, a + MIN_ANGLE));
      a = a1;
      return { s, d };
    });
  };
  const paths = [...lay(inner, 84, 128), ...lay(outer, 132, 174)];
  const dim = (s: Segment) => hover !== null && hover.group !== s.group;

  const center = hover ?? {
    label: view.disk ? "קבצים פעילים" : "סך הכול",
    bytes: view.active.bytes,
  };
  const centerNote = hover
    ? `${formatShare(hover.bytes, total)} ${view.disk ? "מהדיסק" : "מהקבצים"}`
    : view.disk
      ? `מתוך ${formatBytes(view.disk.bytes)} בדיסק`
      : `${formatCount(view.active.files)} קבצים`;

  return (
    <div className="dash-storage__ring">
      <svg
        viewBox={`0 0 ${S} ${S}`}
        role="img"
        aria-label="טבעת חלוקת הנפח: בפנים לפי סוג קובץ, בחוץ לפי מקור"
        onPointerLeave={() => setHover(null)}
      >
        {paths.map(({ s, d }) => (
          <path
            key={s.id}
            d={d}
            fill={s.color}
            stroke="var(--color-canvas)"
            strokeWidth={2}
            tabIndex={0}
            aria-label={`${s.label}: ${formatBytes(s.bytes)}`}
            className="dash-storage__slice"
            style={{ opacity: dim(s) ? 0.28 : 1 }}
            onPointerEnter={() => setHover(s)}
            onFocus={() => setHover(s)}
            onBlur={() => setHover(null)}
          />
        ))}
        <text x={c} y={c - 4} textAnchor="middle" className="dash-storage__ring-value" direction="ltr">
          {formatBytes(center.bytes, { isolate: false })}
        </text>
        <text x={c} y={c + 20} textAnchor="middle" direction="rtl" className="dash-storage__ring-label">
          {center.label}
        </text>
        <text x={c} y={c + 40} textAnchor="middle" direction="rtl" className="dash-storage__ring-note">
          {centerNote}
        </text>
      </svg>

      <ul className="dash-storage__legend">
        {inner.map((k) => {
          const kids = outer.filter((o) => o.group === k.group);
          return (
            <li key={k.id} className={hover && hover.group === k.group ? "is-on" : undefined}>
              <LegendRow seg={k} total={total} onHover={setHover} strong />
              {kids.length > 1 &&
                kids.map((o) => (
                  <LegendRow key={o.id} seg={o} total={total} onHover={setHover} label={o.label.split(" · ")[1]} />
                ))}
              {kids.length === 1 && (
                <div className="dash-storage__legend-only">{kids[0].label.split(" · ")[1]}</div>
              )}
            </li>
          );
        })}
        {view.unsized > 0 && (
          <li className="dash-storage__legend-foot">
            {formatCount(view.unsized)} קבצים נרשמו בלי גודל ולא נספרים בנפח
          </li>
        )}
      </ul>
    </div>
  );
}

function LegendRow({
  seg,
  total,
  onHover,
  strong = false,
  label,
}: {
  seg: Segment;
  total: number;
  onHover: (s: Segment | null) => void;
  strong?: boolean;
  label?: string;
}) {
  return (
    <div
      className={strong ? "dash-storage__legend-row dash-storage__legend-row--kind" : "dash-storage__legend-row"}
      onPointerEnter={() => onHover(seg)}
      onPointerLeave={() => onHover(null)}
    >
      <i style={{ background: seg.color }} aria-hidden />
      <span className="dash-storage__legend-name">{label ?? seg.label}</span>
      <span className="dash-storage__num">{formatBytes(seg.bytes)}</span>
      <span className="dash-storage__share">{strong ? formatShare(seg.bytes, total) : seg.files === null ? "" : `${formatCount(seg.files)} קבצים`}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Months and uploaders
// ---------------------------------------------------------------------------

function MonthBars({ view }: { view: StorageView }) {
  const bars = view.byMonth;
  const max = Math.max(1, ...bars.map((m) => m.image + m.pdf + m.other));
  return (
    <div className="dash-storage__months-wrap">
      <div className="dash-storage__months" role="list">
        {bars.map((m) => {
          const t = m.image + m.pdf + m.other;
          const [y, mo] = m.month.split("-").map(Number);
          const title = `${MONTH_HE[mo - 1]} ${y}: ${t ? `${formatBytes(t, { isolate: false })} · ${formatCount(m.files)} קבצים` : "לא נוסף"}`;
          return (
            <div key={m.month} className="dash-storage__month" role="listitem" title={title}>
              <span className="dash-storage__month-top">{t ? formatBytes(t) : EM_DASH}</span>
              <div className="dash-storage__month-col" style={{ height: t ? Math.max(3, (t / max) * 120) : 0 }}>
                {(["other", "pdf", "image"] as const).map((k) =>
                  m[k] > 0 ? <i key={k} style={{ flexGrow: m[k], background: KIND_COLOR[k] }} /> : null,
                )}
              </div>
              <span className="dash-storage__month-label">{MONTH_HE[mo - 1]}</span>
            </div>
          );
        })}
      </div>
      <div className="dash-storage__key">
        <span><i style={{ background: KIND_COLOR.image }} />{KIND_LABEL.image}</span>
        <span><i style={{ background: KIND_COLOR.pdf }} />{KIND_LABEL.pdf}</span>
      </div>
    </div>
  );
}

/** How many uploaders get a bar of their own; the rest share one. */
const TOP_UPLOADERS = 7;

function UploaderBars({ view }: { view: StorageView }) {
  const workers = useWorkersDirectory().data;
  const names = React.useMemo(
    () => new Map((workers ?? []).map((w) => [String(w.worker_id), w.worker_name])),
    [workers],
  );
  const label = (key: string) => {
    if (!key) return "ללא משתמש רשום";
    const name = names.get(key);
    if (name) return name;
    return /^\d+$/.test(key) ? `עובד ${key}` : key;
  };

  const all = view.byUploader;
  const rows = all.slice(0, TOP_UPLOADERS).map((u) => ({ key: u.key, label: label(u.key), bytes: u.bytes, files: u.files }));
  const rest = all.slice(TOP_UPLOADERS);
  if (rest.length > 0)
    rows.push({
      key: "__rest",
      label: `עוד ${formatCount(rest.length)} משתמשים`,
      bytes: rest.reduce((s, u) => s + u.bytes, 0),
      files: rest.reduce((s, u) => s + u.files, 0),
    });
  if (rows.length === 0) return <div className="dash-storage__empty">אין קבצים פעילים</div>;
  const max = Math.max(1, ...rows.map((r) => r.bytes));

  return (
    <div className="dash-storage__bars">
      {rows.map((r) => (
        <div key={r.key} className="dash-storage__bar">
          <span className="dash-storage__bar-name" title={r.label}>{r.label}</span>
          <span className="dash-storage__bar-track">
            <i style={{ width: `${(r.bytes / max) * 100}%` }} />
          </span>
          <span className="dash-storage__num">
            {formatBytes(r.bytes)} · {formatCount(r.files)} קבצים
          </span>
        </div>
      ))}
    </div>
  );
}
