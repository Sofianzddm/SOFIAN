-- Sales Writing Library — exemples approuvés manuellement (jamais auto depuis envoi)
CREATE TABLE IF NOT EXISTS "sales_writing_examples" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "voice" TEXT NOT NULL,
    "brandName" TEXT,
    "talentName" TEXT,
    "missionId" TEXT,
    "initialDraft" TEXT NOT NULL,
    "correctedDraft" TEXT NOT NULL,
    "note" TEXT,
    "correctionComment" TEXT,
    "styleLessons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "approved" BOOLEAN NOT NULL DEFAULT true,
    "source" TEXT NOT NULL DEFAULT 'manual_feedback',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sales_writing_examples_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "sales_writing_examples_approved_language_voice_updatedAt_idx"
  ON "sales_writing_examples"("approved", "language", "voice", "updatedAt");

CREATE INDEX IF NOT EXISTS "sales_writing_examples_userId_updatedAt_idx"
  ON "sales_writing_examples"("userId", "updatedAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sales_writing_examples_userId_fkey'
  ) THEN
    ALTER TABLE "sales_writing_examples"
      ADD CONSTRAINT "sales_writing_examples_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
