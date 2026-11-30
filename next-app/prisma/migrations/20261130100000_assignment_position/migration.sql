-- Keep the order agents were entered on the ID form. For SubAgent IDs the first row (position 0)
-- is the primary sub-agent and the rest are secondaries.
-- Backfill: rows of the same assignment set (same ID + effective_from) were created one by one in form order,
-- so number them by created_at (then id) within each set. Existing single-agent sets all get position 0.

ALTER TABLE "identifier_agent_assignments" ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0;

UPDATE "identifier_agent_assignments" AS ia
SET "position" = ordered.rn - 1
FROM (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "identifier_id", "effective_from" ORDER BY "created_at", "id") AS rn
  FROM "identifier_agent_assignments"
) AS ordered
WHERE ordered."id" = ia."id";
