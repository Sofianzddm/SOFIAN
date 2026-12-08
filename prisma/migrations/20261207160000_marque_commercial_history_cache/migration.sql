-- Synthèse historique commercial Gmail (pipeline indiv · Leyna) — TTL 48h applicatif
CREATE TABLE IF NOT EXISTS "marque_commercial_history_caches" (
    "id" TEXT NOT NULL,
    "marqueId" TEXT NOT NULL,
    "brandName" TEXT NOT NULL,
    "talentName" TEXT,
    "analyzedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "latestExchangeAt" TIMESTAMP(3),
    "exchangeRefs" JSONB,
    "synthesis" JSONB NOT NULL,
    "scanStatus" TEXT NOT NULL DEFAULT 'empty',
    "source" TEXT NOT NULL DEFAULT 'chatgpt',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "marque_commercial_history_caches_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "marque_commercial_history_caches_marqueId_key"
  ON "marque_commercial_history_caches"("marqueId");

CREATE INDEX IF NOT EXISTS "marque_commercial_history_caches_analyzedAt_idx"
  ON "marque_commercial_history_caches"("analyzedAt");

CREATE INDEX IF NOT EXISTS "marque_commercial_history_caches_brandName_idx"
  ON "marque_commercial_history_caches"("brandName");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'marque_commercial_history_caches_marqueId_fkey'
  ) THEN
    ALTER TABLE "marque_commercial_history_caches"
      ADD CONSTRAINT "marque_commercial_history_caches_marqueId_fkey"
      FOREIGN KEY ("marqueId") REFERENCES "marques"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
