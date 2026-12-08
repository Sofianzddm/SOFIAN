-- Non-destructive: dual-scope commercial intelligence cache
-- (global marque + context talent×recipients)

ALTER TABLE "marque_commercial_history_caches"
  ADD COLUMN IF NOT EXISTS "contextKey" TEXT NOT NULL DEFAULT 'global';

ALTER TABLE "marque_commercial_history_caches"
  ADD COLUMN IF NOT EXISTS "scope" TEXT NOT NULL DEFAULT 'global';

UPDATE "marque_commercial_history_caches"
SET "contextKey" = 'global'
WHERE "contextKey" IS NULL OR "contextKey" = '';

UPDATE "marque_commercial_history_caches"
SET "scope" = 'global'
WHERE "scope" IS NULL OR "scope" = '';

-- Drop old unique(marqueId) if present
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'marque_commercial_history_caches_marqueId_key'
  ) THEN
    ALTER TABLE "marque_commercial_history_caches"
      DROP CONSTRAINT "marque_commercial_history_caches_marqueId_key";
  END IF;
END $$;

-- Also drop via index name variants Prisma may have used
DROP INDEX IF EXISTS "marque_commercial_history_caches_marqueId_key";

CREATE UNIQUE INDEX IF NOT EXISTS "marque_commercial_history_caches_marqueId_contextKey_key"
  ON "marque_commercial_history_caches"("marqueId", "contextKey");

CREATE INDEX IF NOT EXISTS "marque_commercial_history_caches_marqueId_scope_idx"
  ON "marque_commercial_history_caches"("marqueId", "scope");
