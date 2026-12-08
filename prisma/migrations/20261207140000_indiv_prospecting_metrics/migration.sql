-- Métriques performance prospection pipeline indiv (comparaison prompts)
CREATE TABLE IF NOT EXISTS "indiv_prospecting_metrics" (
    "id" TEXT NOT NULL,
    "missionId" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "senderEmail" TEXT,
    "senderVoice" TEXT,
    "talentId" TEXT,
    "talentName" TEXT,
    "marqueId" TEXT,
    "brandName" TEXT NOT NULL,
    "draftedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "repliedAt" TIMESTAMP(3),
    "positiveReply" BOOLEAN NOT NULL DEFAULT false,
    "briefReceived" BOOLEAN NOT NULL DEFAULT false,
    "meetingBooked" BOOLEAN NOT NULL DEFAULT false,
    "collabSigned" BOOLEAN NOT NULL DEFAULT false,
    "revenueEur" DECIMAL(12,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "indiv_prospecting_metrics_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "indiv_prospecting_metrics_missionId_key" ON "indiv_prospecting_metrics"("missionId");
CREATE INDEX IF NOT EXISTS "indiv_prospecting_metrics_promptVersion_sentAt_idx" ON "indiv_prospecting_metrics"("promptVersion", "sentAt");
CREATE INDEX IF NOT EXISTS "indiv_prospecting_metrics_senderVoice_sentAt_idx" ON "indiv_prospecting_metrics"("senderVoice", "sentAt");

ALTER TABLE "indiv_prospecting_metrics"
  ADD CONSTRAINT "indiv_prospecting_metrics_missionId_fkey"
  FOREIGN KEY ("missionId") REFERENCES "contact_missions"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
