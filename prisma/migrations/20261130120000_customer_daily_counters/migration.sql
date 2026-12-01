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
