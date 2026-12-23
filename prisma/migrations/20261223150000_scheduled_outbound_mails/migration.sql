-- File d'envois programmés (Cannes, projets strategy, FW, inbound, demandes).
CREATE TABLE IF NOT EXISTS "scheduled_outbound_mails" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "subject" TEXT NOT NULL,
    "bodyHtml" TEXT NOT NULL,
    "fromEmail" TEXT,
    "payload" JSONB,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "createdById" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scheduled_outbound_mails_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "scheduled_outbound_mails_status_scheduledAt_idx"
  ON "scheduled_outbound_mails"("status", "scheduledAt");

CREATE INDEX IF NOT EXISTS "scheduled_outbound_mails_kind_targetId_status_idx"
  ON "scheduled_outbound_mails"("kind", "targetId", "status");
