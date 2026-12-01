-- =============================================================================
-- מונה המארזים במזהה: לפי לקוח ויום
-- =============================================================================
-- נבנה אוטומטית על ידי build-upgrade.mjs מתוך:
--   prisma/migrations/20261130120000_customer_daily_counters/migration.sql
--
-- מה קורה כשמריצים (בטרנזקציה אחת, הכול או כלום):
--   א. בדיקות מקדימות: המיגרציה הקודמת (20261126140000_report_external_approval) רשומה,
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
  IF EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name = '20261130120000_customer_daily_counters') THEN
    RAISE EXCEPTION 'מיגרציית המונה לפי לקוח כבר הוחלה. לא בוצע כלום.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name = '20261126140000_report_external_approval') THEN
    RAISE EXCEPTION 'המיגרציה הקודמת (20261126140000_report_external_approval) חסרה — להריץ קודם את db/upgrades/2026-11-26-report-external-approval. לא בוצע כלום.';
  END IF;
END
$check$;

-- ================================================================= ב. המיגרציה
-- ============================================================================
-- The package counter in a box id (CCC ddMMyy NNNN SS, docs/features/packages/PLAN.md §2) counts
-- per customer code and day instead of one counter shared by every customer: each customer's
-- boxes start at 0001 every day, and a deleted shipment's boxes that were never taken in give
-- their numbers back (lib/packages/lifecycle.ts reservePackageCounters / releasePackageCounters).
--
-- Keyed by the code itself, not the customer: (code, day) is exactly the id's prefix, so the id
-- stays unique even when two customers share a code or a code changes.
--
-- Nothing is copied over: a (code, day) row is created on its first box, starting above every id
-- of that prefix already in items and above daily_counters for that day — so on the day of the
-- switch no number minted under the shared counter is minted again. daily_counters stays as it
-- is and is no longer written by the app.
--
-- Additive: the previous image never reads the table. Run it right before the new image.
-- ============================================================================

CREATE TABLE IF NOT EXISTS "customer_daily_counters" (
    "customer_code" VARCHAR(3) NOT NULL,
    "date_key"      DATE       NOT NULL,
    "counter"       INTEGER    NOT NULL,

    CONSTRAINT "customer_daily_counters_pkey" PRIMARY KEY ("customer_code", "date_key")
);

-- ================================================================= ג. רישום
INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
VALUES (gen_random_uuid()::text, '493c4ea804b2c84049c112b178f3612829008e03dc635ae4c4e41cd9f5766b3b', now(), '20261130120000_customer_daily_counters', NULL, NULL, now(), 1);

COMMIT;

-- ============================================================ ד. בדיקה (קריאה בלבד)
SELECT 'טבלת customer_daily_counters' AS בדיקה,
       CASE WHEN to_regclass('public.customer_daily_counters') IS NULL THEN 'חסרה' ELSE 'קיימת' END AS תוצאה
UNION ALL
SELECT 'רישום המיגרציה', count(*)::text FROM _prisma_migrations WHERE migration_name = '20261130120000_customer_daily_counters';
