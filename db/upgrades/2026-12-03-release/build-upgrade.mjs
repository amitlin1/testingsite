// Builds ONE production upgrade file for the 2026-12-03 release: every migration added since the
// last production upgrade (20261119120000_report_closing_signer_role, deployed 2026-11-22), in
// order, in one transaction:
//
//   1. 20261126120000_drop_sent_shipment_code     (db/upgrades/2026-11-26-drop-sent-shipment-code)
//   2. 20261126130000_report_step_backs_block     (db/upgrades/2026-11-26-report-step-backs-block)
//   3. 20261126140000_report_external_approval    (db/upgrades/2026-11-26-report-external-approval)
//   4. 20261130120000_customer_daily_counters     (db/upgrades/2026-11-30-customer-daily-counters)
//
// Unlike the one-per-migration files, this one does not stop when a migration is already
// registered: all four are idempotent (IF EXISTS / IF NOT EXISTS / "the template has it already"),
// so each one runs again harmlessly and only a missing _prisma_migrations row is inserted. That
// makes the file safe on a production that already ran some of the separate files.
//
// The SQL of each migration is byte-for-byte the file Prisma knows, and each bookkeeping row
// carries its real checksum (sha256 of the LF file), so a later `prisma migrate deploy` sees all
// four as applied.
//
//   node db/upgrades/2026-12-03-release/build-upgrade.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..", "..", "..");

const BASE = "20261119120000_report_closing_signer_role";

const MIGRATIONS = [
  {
    name: "20261126120000_drop_sent_shipment_code",
    title: "מחיקת \"קוד משלוח יוצא\" מהחזרות משלוחים",
    what: [
      "העמודה shipment_history.sent_shipment_code נמחקת.",
      "⚠ הרסני: הקודים שהוקלדו בהחזרות קודמות נמחקים איתה (אין שחזור בלי גיבוי).",
      "ה-image הקודם כותב את העמודה בכל החזרה — לכן מעלים את ה-image החדש מיד אחרי הקובץ.",
    ],
  },
  {
    name: "20261126130000_report_step_backs_block",
    title: "בלוק \"החזרות לבדיקה חוזרת\" בדוח הפריט",
    what: [
      "נתונים בלבד: בלוק StepBacks נוסף לתבנית הכללית ולכל תבנית מסלול שיש בה תוכן.",
      "דוחות שכבר ננעלו (PDF סופי) לא משתנים.",
    ],
  },
  {
    name: "20261126140000_report_external_approval",
    title: "אישור גורם חיצוני לדוח שיצא \"לא תקין\"",
    what: [
      "8 עמודות חדשות ב-item_reports (external_*).",
      "שורת חתימה \"גורם חיצוני\" נוספת אחרי שורת המאשר הסופי בכל תבנית שיש בה כזו.",
    ],
  },
  {
    name: "20261130120000_customer_daily_counters",
    title: "מונה המארזים במזהה: לפי לקוח ויום",
    what: [
      "טבלה חדשה customer_daily_counters (ריקה). שום נתון קיים לא משתנה.",
      "daily_counters נשארת ולא נכתבת יותר.",
    ],
  },
].map((m) => {
  const sql = readFileSync(path.join(repo, "prisma", "migrations", m.name, "migration.sql"), "utf8");
  // .gitattributes keeps *.sql LF; refuse a CRLF checkout rather than write a checksum
  // that Prisma (reading the LF file in the container) would not agree with.
  if (sql.includes("\r")) throw new Error(`${m.name}/migration.sql has CRLF line endings — check out with LF first`);
  return { ...m, sql, checksum: createHash("sha256").update(Buffer.from(sql, "utf8")).digest("hex") };
});

const list = (arr) => `ARRAY[${arr.map((s) => `'${s}'`).join(", ")}]`;
const names = MIGRATIONS.map((m) => m.name);

const header = `-- =============================================================================
-- שדרוג DB הייצור — גרסת 2026-12-03 (קובץ אחד, כל המיגרציות לפי הסדר)
-- =============================================================================
-- נבנה אוטומטית על ידי db/upgrades/2026-12-03-release/build-upgrade.mjs — לא לערוך ידנית.
--
-- נקודת המוצא: הייצור עודכן לאחרונה ב-22/11 עד המיגרציה
--   ${BASE}
-- הקובץ מוסיף את כל מה שנוצר מאז, לפי הסדר:
${MIGRATIONS.map((m, i) => `--   ${i + 1}. ${m.name}\n--      ${m.title}`).join("\n")}
--
-- מה קורה כשמריצים (בטרנזקציה אחת — הכול או כלום):
--   א. בדיקה מקדימה: ${BASE} רשומה ב-_prisma_migrations.
--      אם היא חסרה, הייצור לא במצב שהקובץ הזה מצפה לו — נעצר ולא משנה כלום.
--   ב. ארבע המיגרציות לפי הסדר (כל אחת זהה בדיוק לקובץ שלה ב-prisma/migrations).
--      כולן בטוחות להרצה חוזרת: מיגרציה שכבר רצה (למשל מקובץ נפרד ב-db/upgrades)
--      פשוט לא משנה כלום בפעם השנייה.
--   ג. רישום ב-_prisma_migrations — רק למיגרציות שעוד לא רשומות (checksum זהה לקובץ).
--   ד. בסוף: טבלת בדיקה אחת (קריאה בלבד). בעמודה "צפוי" כתוב מה צריך לראות.
--
-- ⚠ מיגרציה 1 מוחקת עמודה (קוד משלוח יוצא) — הרסני. לכן:
--   1. גיבוי טרי של ה-DB לפני ההרצה.
--   2. סדר הפריסה: להריץ את הקובץ ומיד אחריו להעלות את ה-image החדש של האפליקציה.
--      בין שני הצעדים החזרת משלוח נכשלת (ה-image הקודם כותב את העמודה שנמחקה).
--
-- הרצה ב-DBeaver: לפתוח את הקובץ, Alt+X (Execute script) — לא Ctrl+Enter.
-- ב-psql (מומלץ):
--   docker exec -i <postgres-container> psql -U <user> -d <db> -v ON_ERROR_STOP=1 < UPGRADE-2026-12-03.sql
-- הרצה חוזרת של הקובץ כולו בטוחה ולא משנה דבר.
-- גרסת הסכמה (metrics_schema_version) לא משתנה.
-- =============================================================================

BEGIN;

-- ===================================================================== א. בדיקה מקדימה
DO $check$
DECLARE
  v_done text;
BEGIN
  IF to_regclass('public._prisma_migrations') IS NULL THEN
    RAISE EXCEPTION 'אין טבלת _prisma_migrations — זה לא בסיס הנתונים של המערכת. לא בוצע כלום.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name = '${BASE}') THEN
    RAISE EXCEPTION 'המיגרציה ${BASE} חסרה — הייצור לא מעודכן לגרסה של 22/11. להריץ קודם את db/upgrades/2026-11-19-report-closing-role (ואת מה שלפניה). לא בוצע כלום.';
  END IF;
  SELECT string_agg(migration_name, ', ' ORDER BY migration_name) INTO v_done
    FROM _prisma_migrations WHERE migration_name = ANY (${list(names)});
  IF v_done IS NOT NULL THEN
    RAISE NOTICE 'כבר רשומות (ירוצו שוב בלי שינוי): %', v_done;
  END IF;
  RAISE NOTICE 'בדיקה מקדימה עברה.';
END
$check$;
`;

const sections = MIGRATIONS.map((m, i) => `
-- =============================================================================
-- ב.${i + 1} מתוך ${MIGRATIONS.length} — ${m.title}
--      prisma/migrations/${m.name}/migration.sql
${m.what.map((w) => `--      ${w}`).join("\n")}
-- =============================================================================
${m.sql.trimEnd()}
`).join("");

const bookkeeping = `
-- ===================================================================== ג. רישום המיגרציות
-- בלי השורות האלה, פריסה עתידית תחשוב שהמיגרציות לא רצו.
${MIGRATIONS.map((m) => `INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
SELECT gen_random_uuid()::text, '${m.checksum}', now(), '${m.name}', NULL, NULL, now(), 1
 WHERE NOT EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name = '${m.name}');`).join("\n\n")}

COMMIT;
`;

const verify = `
-- ============================================================ ד. בדיקה (קריאה בלבד)
SELECT 'רישום 4 המיגרציות' AS בדיקה,
       count(*)::text AS תוצאה, '4' AS צפוי
  FROM _prisma_migrations WHERE migration_name = ANY (${list(names)})
UNION ALL
SELECT '1. עמודת קוד משלוח יוצא', count(*)::text, '0'
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'shipment_history' AND column_name = 'sent_shipment_code'
UNION ALL
SELECT '2. תבנית כללית עם תוכן ובלי בלוק החזרות', count(*)::text, '0'
  FROM report_general_template
 WHERE jsonb_typeof("template"::jsonb->'content') = 'array'
   AND jsonb_array_length("template"::jsonb->'content') > 0
   AND NOT ("template"::jsonb->'content' @> '[{"type": "StepBacks"}]'::jsonb)
UNION ALL
SELECT '2. תבניות מסלול עם תוכן ובלי בלוק החזרות', count(*)::text, '0'
  FROM report_templates
 WHERE jsonb_typeof("template"::jsonb->'content') = 'array'
   AND jsonb_array_length("template"::jsonb->'content') > 0
   AND NOT ("template"::jsonb->'content' @> '[{"type": "StepBacks"}]'::jsonb)
UNION ALL
SELECT '3. עמודות האישור החיצוני ב-item_reports', count(*)::text, '8'
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'item_reports' AND column_name LIKE 'external\\_%'
UNION ALL
SELECT '3. תבניות עם מאשר סופי ובלי שורת גורם חיצוני', (
         SELECT count(*) FROM (
           SELECT "template"::jsonb->'content' AS c FROM report_general_template
           UNION ALL SELECT "template"::jsonb->'content' FROM report_templates) t
          WHERE jsonb_typeof(c) = 'array'
            AND c @> '[{"type": "Signature", "props": {"bind": "final"}}]'::jsonb
            AND NOT (c @> '[{"type": "Signature", "props": {"bind": "external"}}]'::jsonb))::text, '0'
UNION ALL
SELECT '4. טבלת customer_daily_counters',
       CASE WHEN to_regclass('public.customer_daily_counters') IS NULL THEN 'חסרה' ELSE 'קיימת' END, 'קיימת';
`;

const out = (header + sections + bookkeeping + verify).replace(/\r\n/g, "\n");
const outPath = path.join(here, "UPGRADE-2026-12-03.sql");
writeFileSync(outPath, out);
console.log(`wrote ${path.relative(repo, outPath)} (${out.split("\n").length} lines)`);
for (const m of MIGRATIONS) console.log(`  ${m.name}  sha256 ${m.checksum}`);
