// Builds the production upgrade for the package counter per customer and day
// (docs/features/packages/PLAN.md §2):
//   1-customer-daily-counters.sql  ← prisma/migrations/20261130120000_customer_daily_counters
// so the SQL that runs in production is byte-for-byte the migration Prisma knows, and the
// _prisma_migrations row carries its real checksum (a later `prisma migrate deploy`
// then sees it as applied and never runs it again).
//
//   node db/upgrades/2026-11-30-customer-daily-counters/build-upgrade.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..", "..", "..");

const readMigration = (name) => {
  const sql = readFileSync(path.join(repo, "prisma", "migrations", name, "migration.sql"), "utf8");
  return { name, sql, checksum: createHash("sha256").update(Buffer.from(sql, "utf8")).digest("hex") };
};

const m = readMigration("20261130120000_customer_daily_counters");
const prev = "20261126140000_report_external_approval";

const out = `-- =============================================================================
-- מונה המארזים במזהה: לפי לקוח ויום
-- =============================================================================
-- נבנה אוטומטית על ידי build-upgrade.mjs מתוך:
--   prisma/migrations/${m.name}/migration.sql
--
-- מה קורה כשמריצים (בטרנזקציה אחת, הכול או כלום):
--   א. בדיקות מקדימות: המיגרציה הקודמת (${prev}) רשומה,
--      והמיגרציה הזו עוד לא רשומה.
--   ב. המיגרציה: טבלה חדשה customer_daily_counters (ריקה) — המונה במזהה המארז
--      (CCC ddMMyy NNNN SS) נספר לכל קוד לקוח ויום בנפרד, וכל לקוח מתחיל מ-0001 בכל יום.
--      מחיקת משלוח מחזירה את המספרים של מארזים שלא נקלטו.
--      שום נתון קיים לא משתנה. daily_counters נשארת ולא נכתבת יותר. ביום ההעלאה המונה של
--      כל לקוח מתחיל מעל המונה המשותף של אותו יום, כך ששום מזהה לא מונפק פעמיים.
--   ג. רישום המיגרציה ב-_prisma_migrations (checksum זהה לקובץ המיגרציה).
--   ד. בסוף: שאילתות בדיקה (קריאה בלבד).
--
-- סדר פריסה: להריץ ממש לפני העלאת ה-image החדש. ה-image הקודם לא קורא את הטבלה.
-- גרסת הסכמה (metrics_schema_version) לא משתנה.
--
-- לפני ההרצה: גיבוי של ה-DB.
-- הרצה ב-DBeaver: לפתוח את הקובץ, Alt+X (Execute script).
-- ב-psql:  psql -U <user> -d <db> -v ON_ERROR_STOP=1 -f 1-customer-daily-counters.sql
-- הרצה חוזרת נעצרת בבדיקה המקדימה ("כבר הוחלה") ולא משנה דבר — זה תקין.
-- =============================================================================

BEGIN;

-- ===================================================================== א. בדיקות
DO $check$
BEGIN
  IF EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name = '${m.name}') THEN
    RAISE EXCEPTION 'מיגרציית המונה לפי לקוח כבר הוחלה. לא בוצע כלום.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name = '${prev}') THEN
    RAISE EXCEPTION 'המיגרציה הקודמת (${prev}) חסרה — להריץ קודם את db/upgrades/2026-11-26-report-external-approval. לא בוצע כלום.';
  END IF;
END
$check$;

-- ================================================================= ב. המיגרציה
${m.sql.trimEnd()}

-- ================================================================= ג. רישום
INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
VALUES (gen_random_uuid()::text, '${m.checksum}', now(), '${m.name}', NULL, NULL, now(), 1);

COMMIT;

-- ============================================================ ד. בדיקה (קריאה בלבד)
SELECT 'טבלת customer_daily_counters' AS בדיקה,
       CASE WHEN to_regclass('public.customer_daily_counters') IS NULL THEN 'חסרה' ELSE 'קיימת' END AS תוצאה
UNION ALL
SELECT 'רישום המיגרציה', count(*)::text FROM _prisma_migrations WHERE migration_name = '${m.name}';
`;

const outPath = path.join(here, "1-customer-daily-counters.sql");
writeFileSync(outPath, out.replace(/\r\n/g, "\n"));
console.log(`wrote ${path.relative(repo, outPath)} (${out.split("\n").length} lines, migration sha256 ${m.checksum})`);
