-- =============================================================================
-- שדרוג DB הייצור — גרסת 2026-12-03 (קובץ אחד, כל המיגרציות לפי הסדר)
-- =============================================================================
-- נבנה אוטומטית על ידי db/upgrades/2026-12-03-release/build-upgrade.mjs — לא לערוך ידנית.
--
-- נקודת המוצא: הייצור עודכן לאחרונה ב-22/11 עד המיגרציה
--   20261119120000_report_closing_signer_role
-- הקובץ מוסיף את כל מה שנוצר מאז, לפי הסדר:
--   1. 20261126120000_drop_sent_shipment_code
--      מחיקת "קוד משלוח יוצא" מהחזרות משלוחים
--   2. 20261126130000_report_step_backs_block
--      בלוק "החזרות לבדיקה חוזרת" בדוח הפריט
--   3. 20261126140000_report_external_approval
--      אישור גורם חיצוני לדוח שיצא "לא תקין"
--   4. 20261130120000_customer_daily_counters
--      מונה המארזים במזהה: לפי לקוח ויום
--
-- מה קורה כשמריצים (בטרנזקציה אחת — הכול או כלום):
--   א. בדיקה מקדימה: 20261119120000_report_closing_signer_role רשומה ב-_prisma_migrations.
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
  IF NOT EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name = '20261119120000_report_closing_signer_role') THEN
    RAISE EXCEPTION 'המיגרציה 20261119120000_report_closing_signer_role חסרה — הייצור לא מעודכן לגרסה של 22/11. להריץ קודם את db/upgrades/2026-11-19-report-closing-role (ואת מה שלפניה). לא בוצע כלום.';
  END IF;
  SELECT string_agg(migration_name, ', ' ORDER BY migration_name) INTO v_done
    FROM _prisma_migrations WHERE migration_name = ANY (ARRAY['20261126120000_drop_sent_shipment_code', '20261126130000_report_step_backs_block', '20261126140000_report_external_approval', '20261130120000_customer_daily_counters']);
  IF v_done IS NOT NULL THEN
    RAISE NOTICE 'כבר רשומות (ירוצו שוב בלי שינוי): %', v_done;
  END IF;
  RAISE NOTICE 'בדיקה מקדימה עברה.';
END
$check$;

-- =============================================================================
-- ב.1 מתוך 4 — מחיקת "קוד משלוח יוצא" מהחזרות משלוחים
--      prisma/migrations/20261126120000_drop_sent_shipment_code/migration.sql
--      העמודה shipment_history.sent_shipment_code נמחקת.
--      ⚠ הרסני: הקודים שהוקלדו בהחזרות קודמות נמחקים איתה (אין שחזור בלי גיבוי).
--      ה-image הקודם כותב את העמודה בכל החזרה — לכן מעלים את ה-image החדש מיד אחרי הקובץ.
-- =============================================================================
-- ============================================================================
-- The outgoing shipment code is gone: a return (shipment_history) is known by
-- its shipment, date, sender and signature only. The return form no longer asks
-- for it, and the history groups one send's lines by its signature file.
--
-- DESTRUCTIVE: the codes already typed into past returns are deleted with the
-- column. The previous image writes the column (NOT NULL) on every return, so
-- run this together with the new image — between the two, returns fail.
-- Idempotent.
-- ============================================================================

ALTER TABLE "shipment_history" DROP COLUMN IF EXISTS "sent_shipment_code";

-- =============================================================================
-- ב.2 מתוך 4 — בלוק "החזרות לבדיקה חוזרת" בדוח הפריט
--      prisma/migrations/20261126130000_report_step_backs_block/migration.sql
--      נתונים בלבד: בלוק StepBacks נוסף לתבנית הכללית ולכל תבנית מסלול שיש בה תוכן.
--      דוחות שכבר ננעלו (PDF סופי) לא משתנים.
-- =============================================================================
-- ============================================================================
-- The item report lists every time the item was sent back to the test before
-- ("חזרה לבדיקה הקודמת"): when, from which step to which, who sent it back and
-- the reason they gave (required since this change, kept in the ledger event's
-- payload.reason). The new "StepBacks" block prints that table, and nothing on
-- an item that never went back.
--
-- For the general template and every route's own template without a StepBacks
-- block, one is inserted right after the last top-level ResultsTable /
-- StepDetails block; a template with neither gets it right before its first
-- Signature block, or at the end. An empty template (no blocks) is left empty —
-- its route keeps reporting with the general template.
--
-- Reports already final are frozen PDFs and do not change.
--
-- Data only, no schema change. The previous image skips a block type it does not
-- know (render-react), so running this before the new image changes nothing it
-- prints. Idempotent: a second run finds the block and changes nothing.
-- ============================================================================

CREATE OR REPLACE FUNCTION pg_temp.report_with_step_backs(t jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $fn$
DECLARE
  content     jsonb := t->'content';
  out_content jsonb := '[]'::jsonb;
  block       jsonb := '{"type": "StepBacks", "props": {"id": "StepBacks-auto", "showTitle": true, "width": "full"}}'::jsonb;
  after_i     bigint;
  sign_i      bigint;
  r           record;
BEGIN
  -- An empty template stays empty: its route reports with the general one (templateHasContent).
  IF t IS NULL OR jsonb_typeof(content) IS DISTINCT FROM 'array' OR jsonb_array_length(content) = 0 THEN
    RETURN t;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(content) e WHERE e->>'type' = 'StepBacks') THEN
    RETURN t;
  END IF;
  SELECT max(e.i) INTO after_i FROM jsonb_array_elements(content) WITH ORDINALITY AS e(value, i)
   WHERE e.value->>'type' IN ('ResultsTable', 'StepDetails');
  SELECT min(e.i) INTO sign_i FROM jsonb_array_elements(content) WITH ORDINALITY AS e(value, i)
   WHERE e.value->>'type' = 'Signature';

  FOR r IN SELECT e.value AS n, e.i FROM jsonb_array_elements(content) WITH ORDINALITY AS e(value, i) ORDER BY e.i LOOP
    IF after_i IS NULL AND sign_i IS NOT NULL AND r.i = sign_i THEN
      out_content := out_content || jsonb_build_array(block);
    END IF;
    out_content := out_content || jsonb_build_array(r.n);
    IF after_i IS NOT NULL AND r.i = after_i THEN
      out_content := out_content || jsonb_build_array(block);
    END IF;
  END LOOP;
  IF after_i IS NULL AND sign_i IS NULL THEN
    out_content := out_content || jsonb_build_array(block);
  END IF;
  RETURN jsonb_set(t, '{content}', out_content);
END
$fn$;

UPDATE "report_general_template"
   SET "template" = pg_temp.report_with_step_backs("template"::jsonb),
       "updated_at" = CURRENT_TIMESTAMP,
       "updated_by" = 'migration',
       "updated_by_name" = 'עדכון מערכת: החזרות לבדיקה חוזרת'
 WHERE pg_temp.report_with_step_backs("template"::jsonb) IS DISTINCT FROM "template"::jsonb;

UPDATE "report_templates"
   SET "template" = pg_temp.report_with_step_backs("template"::jsonb),
       "updated_at" = CURRENT_TIMESTAMP,
       "updated_by" = 'migration',
       "updated_by_name" = 'עדכון מערכת: החזרות לבדיקה חוזרת'
 WHERE pg_temp.report_with_step_backs("template"::jsonb) IS DISTINCT FROM "template"::jsonb;

DROP FUNCTION pg_temp.report_with_step_backs(jsonb);

-- =============================================================================
-- ב.3 מתוך 4 — אישור גורם חיצוני לדוח שיצא "לא תקין"
--      prisma/migrations/20261126140000_report_external_approval/migration.sql
--      8 עמודות חדשות ב-item_reports (external_*).
--      שורת חתימה "גורם חיצוני" נוספת אחרי שורת המאשר הסופי בכל תבנית שיש בה כזו.
-- =============================================================================
-- ============================================================================
-- An external approval of a report that came out "לא תקין" (docs/features/ITEM_REPORTS.md):
-- someone outside the system examined the item and passes it, signing on the screen of the
-- manager who shows them the report. It stands for the final signature (it locks the report),
-- and the failed steps are passed with it (test_results.details.external_approval).
--
--   * item_reports.external_*: the approval — the approver's name, role / body and reason, the
--     drawn signature (MinIO key), the manager who showed the report, when, and the finish it was
--     given for (external_signed_finished_at = item_routes.finished_at, as the other signatures).
--   * In the general template and every route's own template, a "גורם חיצוני" signature row
--     (bind "external") right after the final signature's row. It prints only on a report an
--     external approver approved — there in place of the final row. A template without a final
--     signature row gets none (its report is frozen at the finish; nothing can approve it). Only
--     top-level blocks are looked at (signature blocks are never nested).
--
-- Reports already final are frozen PDFs and do not change.
--
-- Additive: the previous image never reads the columns, and does not know the "external" bind —
-- it prints that row as an empty signature row. Run it right before the new image.
-- Idempotent: a template that has an "external" row already is left as it is.
-- ============================================================================

ALTER TABLE "item_reports" ADD COLUMN IF NOT EXISTS "external_signature_key"      VARCHAR(1024);
ALTER TABLE "item_reports" ADD COLUMN IF NOT EXISTS "external_signed_by_name"     TEXT;
ALTER TABLE "item_reports" ADD COLUMN IF NOT EXISTS "external_signed_by_role"     TEXT;
ALTER TABLE "item_reports" ADD COLUMN IF NOT EXISTS "external_note"               TEXT;
ALTER TABLE "item_reports" ADD COLUMN IF NOT EXISTS "external_presented_by"       VARCHAR(255);
ALTER TABLE "item_reports" ADD COLUMN IF NOT EXISTS "external_presented_by_name"  TEXT;
ALTER TABLE "item_reports" ADD COLUMN IF NOT EXISTS "external_signed_at"          TIMESTAMPTZ(6);
ALTER TABLE "item_reports" ADD COLUMN IF NOT EXISTS "external_signed_finished_at" TIMESTAMP(6);

CREATE OR REPLACE FUNCTION pg_temp.report_external_row(t jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $fn$
DECLARE
  content     jsonb := t->'content';
  out_content jsonb := '[]'::jsonb;
  n           jsonb;
  i           bigint;
  last_final  bigint;
  row_block   jsonb := jsonb_build_object(
    'type', 'Signature',
    'props', jsonb_build_object(
      'id', 'Signature-external-approval',
      'bind', 'external',
      'cells', jsonb_build_array(
        jsonb_build_object('kind', 'role',      'label', 'תפקיד / גוף',  'text', 'גורם חיצוני', 'weight', 1),
        jsonb_build_object('kind', 'fullName',  'label', 'שם ושם משפחה', 'text', '',            'weight', 1),
        jsonb_build_object('kind', 'date',      'label', 'תאריך',        'text', '',            'weight', 1),
        jsonb_build_object('kind', 'signature', 'label', 'חתימה',        'text', '',            'weight', 1)
      ),
      'width', 'full'
    )
  );
BEGIN
  IF t IS NULL OR jsonb_typeof(content) IS DISTINCT FROM 'array' THEN
    RETURN t;
  END IF;
  -- Already there: nothing to do.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(content) e
              WHERE e->>'type' = 'Signature' AND e->'props'->>'bind' = 'external') THEN
    RETURN t;
  END IF;
  SELECT max(e.i) INTO last_final
    FROM jsonb_array_elements(content) WITH ORDINALITY AS e(value, i)
   WHERE e.value->>'type' = 'Signature' AND e.value->'props'->>'bind' = 'final';
  IF last_final IS NULL THEN
    RETURN t;
  END IF;
  FOR n, i IN SELECT e.value, e.i FROM jsonb_array_elements(content) WITH ORDINALITY AS e(value, i) ORDER BY e.i LOOP
    out_content := out_content || jsonb_build_array(n);
    IF i = last_final THEN
      out_content := out_content || jsonb_build_array(row_block);
    END IF;
  END LOOP;
  RETURN jsonb_set(t, '{content}', out_content);
END
$fn$;

UPDATE "report_general_template"
   SET "template" = pg_temp.report_external_row("template"::jsonb),
       "updated_at" = CURRENT_TIMESTAMP,
       "updated_by" = 'migration',
       "updated_by_name" = 'עדכון מערכת: חתימת גורם חיצוני'
 WHERE pg_temp.report_external_row("template"::jsonb) IS DISTINCT FROM "template"::jsonb;

UPDATE "report_templates"
   SET "template" = pg_temp.report_external_row("template"::jsonb),
       "updated_at" = CURRENT_TIMESTAMP,
       "updated_by" = 'migration',
       "updated_by_name" = 'עדכון מערכת: חתימת גורם חיצוני'
 WHERE pg_temp.report_external_row("template"::jsonb) IS DISTINCT FROM "template"::jsonb;

DROP FUNCTION pg_temp.report_external_row(jsonb);

-- =============================================================================
-- ב.4 מתוך 4 — מונה המארזים במזהה: לפי לקוח ויום
--      prisma/migrations/20261130120000_customer_daily_counters/migration.sql
--      טבלה חדשה customer_daily_counters (ריקה). שום נתון קיים לא משתנה.
--      daily_counters נשארת ולא נכתבת יותר.
-- =============================================================================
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

-- ===================================================================== ג. רישום המיגרציות
-- בלי השורות האלה, פריסה עתידית תחשוב שהמיגרציות לא רצו.
INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
SELECT gen_random_uuid()::text, '049f2989a68cfc6d35624ffbade213387e6b54a958d6b1601269d40cb6a45c78', now(), '20261126120000_drop_sent_shipment_code', NULL, NULL, now(), 1
 WHERE NOT EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name = '20261126120000_drop_sent_shipment_code');

INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
SELECT gen_random_uuid()::text, '93ef78696f7dae36b13a56a123ab85428b9e77152701933cb0e781ddbbb8ca54', now(), '20261126130000_report_step_backs_block', NULL, NULL, now(), 1
 WHERE NOT EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name = '20261126130000_report_step_backs_block');

INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
SELECT gen_random_uuid()::text, '3b3e4b91644efabcbc3c16bbf13e62eabfaf92d628e63ac8a5384da7c2afe261', now(), '20261126140000_report_external_approval', NULL, NULL, now(), 1
 WHERE NOT EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name = '20261126140000_report_external_approval');

INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
SELECT gen_random_uuid()::text, '493c4ea804b2c84049c112b178f3612829008e03dc635ae4c4e41cd9f5766b3b', now(), '20261130120000_customer_daily_counters', NULL, NULL, now(), 1
 WHERE NOT EXISTS (SELECT 1 FROM _prisma_migrations WHERE migration_name = '20261130120000_customer_daily_counters');

COMMIT;

-- ============================================================ ד. בדיקה (קריאה בלבד)
SELECT 'רישום 4 המיגרציות' AS בדיקה,
       count(*)::text AS תוצאה, '4' AS צפוי
  FROM _prisma_migrations WHERE migration_name = ANY (ARRAY['20261126120000_drop_sent_shipment_code', '20261126130000_report_step_backs_block', '20261126140000_report_external_approval', '20261130120000_customer_daily_counters'])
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
 WHERE table_schema = 'public' AND table_name = 'item_reports' AND column_name LIKE 'external\_%'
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
